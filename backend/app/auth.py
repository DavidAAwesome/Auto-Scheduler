"""Firebase owns sign-in; the API verifies Firebase ID tokens and keeps one MongoDB user per Firebase uid."""
from datetime import datetime, timezone
from functools import lru_cache
import ssl

import certifi
import jwt
from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.config import get_settings
from app.database import get_database
from app.signup_codes import is_verified

router = APIRouter(prefix='/auth', tags=['auth'])
security = HTTPBearer(auto_error=False)
FIREBASE_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'


class PublicUser(BaseModel):
    id: str
    name: str
    email: str
    avatarUrl: str | None = None
    # True once the address was confirmed by a sign-up code or by Google/Firebase.
    emailVerified: bool = False
    # False only for accounts created since the setup screen existed, until they finish it (POST /auth/setup).
    setupComplete: bool = True


def public_user(user):
    """avatarUrl is a path on this API (see app/avatars.py), unique per uploaded image."""
    avatar_id = user.get('avatarId')
    return PublicUser(
        id=str(user['_id']),
        name=user['name'],
        email=user['email'],
        avatarUrl=f'/avatars/{avatar_id}' if avatar_id else None,
        emailVerified=bool(user.get('email_verified')),
        # Accounts from before the setup screen have no flag and already use the app, so they count as set up.
        setupComplete=user.get('setup_complete', True) is not False,
    )


def unauthorized():
    return HTTPException(status_code=401, detail='Please sign in again.', headers={'WWW-Authenticate': 'Bearer'})


@lru_cache
def jwks_client():
    # Explicit CA bundle for Python installs that lack system roots (see database.py).
    return jwt.PyJWKClient(FIREBASE_JWKS_URL, cache_keys=True,
                           ssl_context=ssl.create_default_context(cafile=certifi.where()))


def signing_key_for(token):
    try:
        return jwks_client().get_signing_key_from_jwt(token).key
    except jwt.PyJWKClientConnectionError:
        raise HTTPException(status_code=503, detail='Cannot reach Firebase to verify your sign-in. Try again shortly.') from None
    except jwt.PyJWKClientError:
        raise unauthorized() from None


def verify_firebase_token(token):
    """Checks signature, expiry, audience and issuer as Firebase documents for ID tokens."""
    if not token:
        raise unauthorized()
    project_id = get_settings().firebase_project_id
    try:
        claims = jwt.decode(token, signing_key_for(token), algorithms=['RS256'], audience=project_id,
                            issuer=f'https://securetoken.google.com/{project_id}', leeway=30,
                            options={'require': ['sub', 'iat', 'exp', 'auth_time']})
    except jwt.InvalidTokenError:
        raise unauthorized() from None
    if not claims['sub'] or claims['auth_time'] > datetime.now(timezone.utc).timestamp() + 30:
        raise unauthorized()
    return claims


def sync_user(claims, db):
    """Creates the user on first sight and keeps name/email in step with Firebase.

    A new account needs a confirmed address: Firebase/Google says so (email_verified), or the address entered a
    correct sign-up code (app/signup_codes.py). Accounts that already exist are not affected.
    """
    email = (claims.get('email') or '').strip().lower()
    updates = {'email': email}
    if claims.get('name'):
        updates['name'] = claims['name'].strip()[:80]
    query = {'firebase_uid': claims['sub']}
    if claims.get('email_verified') is True:
        updates['email_verified'] = True
    if not db.users.find_one(query, {'_id': 1}):
        if claims.get('email_verified') is not True and not is_verified(db, email):
            raise HTTPException(status_code=403, detail='Verify your email with the code we sent before creating an account.')
        updates['email_verified'] = True
    # New accounts choose their hours and pacing on the setup screen before the app opens.
    change = {'$set': updates, '$setOnInsert': {'created_at': datetime.now(timezone.utc), 'setup_complete': False}}
    if 'name' not in updates:
        change['$setOnInsert']['name'] = email.split('@')[0] or 'AutoPlan user'
    try:
        return db.users.find_one_and_update(query, change, upsert=True, return_document=ReturnDocument.AFTER)
    except DuplicateKeyError:  # A concurrent first request created the user.
        return db.users.find_one_and_update(query, {'$set': updates}, return_document=ReturnDocument.AFTER)


def get_current_user(credentials: HTTPAuthorizationCredentials | None = Depends(security), db=Depends(get_database)):
    claims = verify_firebase_token(credentials.credentials if credentials else None)
    return sync_user(claims, db)


@router.get('/me', response_model=PublicUser)
def current_user(response: Response, user=Depends(get_current_user)):
    response.headers['Cache-Control'] = 'no-store'
    return public_user(user)


@router.post('/setup', response_model=PublicUser)
def complete_setup(user=Depends(get_current_user), db=Depends(get_database)):
    """Ends first-run setup. The setup screen saves availability and preferences first; without at least one
    available day the scheduler could never place work, so setup can't finish yet."""
    availability = db.availability.find_one({'user_id': str(user['_id'])}, {'days': 1}) or {}
    if not any(day.get('enabled') for day in availability.get('days') or []):
        raise HTTPException(status_code=409, detail='Choose at least one day you can work, then finish setup.')
    updated = db.users.find_one_and_update({'_id': user['_id']}, {'$set': {'setup_complete': True}},
                                           return_document=ReturnDocument.AFTER)
    return public_user(updated)


@router.delete('/account', status_code=204)
def delete_account(user=Depends(get_current_user), db=Depends(get_database)):
    """Removes AutoPlan data; the client then deletes the Firebase account itself."""
    uid = str(user['_id'])
    for collection in (db.tasks, db.sessions, db.events, db.calendar_connections, db.availability, db.plans,
                       db.schedule_previews, db.schedule_preferences, db.avatars):
        collection.delete_many({'user_id': uid})
    db.users.delete_one({'_id': user['_id']})
