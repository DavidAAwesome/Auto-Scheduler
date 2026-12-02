from datetime import timedelta

import pytest

from app import signup_codes
from firebase_tokens import make_token

EMAIL = 'new.person@example.com'


@pytest.fixture
def sent(monkeypatch):
    """Captures emailed codes instead of sending them."""
    outbox = []
    monkeypatch.setattr(signup_codes, 'send_code_email', lambda email, code: outbox.append((email, code)))
    return outbox


def request_code(client, email=EMAIL):
    return client.post('/auth/signup-code', json={'email': email})


def verify(client, code, email=EMAIL):
    return client.post('/auth/signup-code/verify', json={'email': email, 'code': code})


def first_sign_in(client, email=EMAIL, verified_by_google=False):
    """The browser's first /auth/me after creating the Firebase account (password accounts are not verified by Firebase)."""
    token = make_token(uid='new-uid', email=email, name='New Person', email_verified=True if verified_by_google else None)
    return client.get('/auth/me', headers={'Authorization': 'Bearer ' + token})


def age(db, collection, field, minutes):
    """Moves a stored time into the past."""
    record = db[collection].find_one({'email': EMAIL})
    db[collection].update_one({'_id': record['_id']}, {'$set': {field: record[field] - timedelta(minutes=minutes)}})


def test_correct_code_lets_the_account_be_created(environment, sent):
    client, db = environment
    response = request_code(client, ' New.Person@Example.com ')
    assert response.status_code == 201, response.text
    assert response.json() == {'email': EMAIL, 'expiresInSeconds': 300, 'resendInSeconds': 60}
    assert len(sent) == 1 and sent[0][0] == EMAIL and len(sent[0][1]) == 6 and sent[0][1].isdigit()
    assert verify(client, sent[0][1]).json() == {'verified': True, 'email': EMAIL}
    me = first_sign_in(client)
    assert me.status_code == 200, me.text
    assert me.json()['email'] == EMAIL and me.json()['emailVerified'] is True
    assert db.users.count_documents({'email': EMAIL}) == 1


def test_codes_are_stored_hashed_and_cannot_be_reused(environment, sent):
    client, db = environment
    request_code(client)
    code = sent[0][1]
    stored = db.signup_codes.find_one({'email': EMAIL})
    assert code not in str(stored)
    assert verify(client, code).status_code == 200
    assert verify(client, code).status_code == 400  # Used up.


def test_no_account_without_a_verified_email(environment):
    client, db = environment
    response = first_sign_in(client)
    assert response.status_code == 403
    assert 'Verify your email' in response.json()['detail']
    assert db.users.count_documents({}) == 0


def test_google_confirmed_addresses_need_no_code(environment):
    client, db = environment
    response = first_sign_in(client, verified_by_google=True)
    assert response.status_code == 200 and response.json()['emailVerified'] is True


def test_existing_accounts_still_sign_in(environment):
    client, db = environment
    assert first_sign_in(client, verified_by_google=True).status_code == 200
    db.users.update_one({'email': EMAIL}, {'$unset': {'email_verified': ''}})  # An account from before this feature.
    response = first_sign_in(client)
    assert response.status_code == 200 and response.json()['emailVerified'] is False


def test_wrong_codes_count_down_then_lock(environment, sent):
    client, _ = environment
    request_code(client)
    wrong = '000000' if sent[0][1] != '000000' else '111111'
    messages = [verify(client, wrong).json()['detail'] for _ in range(4)]
    assert messages == ['That code is not right. 4 tries left.', 'That code is not right. 3 tries left.',
                        'That code is not right. 2 tries left.', 'That code is not right. 1 try left.']
    last = verify(client, wrong)
    assert last.status_code == 429
    assert verify(client, sent[0][1]).status_code == 429, 'locked even for the right code'


def test_codes_expire_after_five_minutes(environment, sent):
    client, _ = environment
    request_code(client)
    age(environment[1], 'signup_codes', 'expires_at', 5)
    response = verify(client, sent[0][1])
    assert response.status_code == 410 and 'expired' in response.json()['detail']


def test_a_new_code_replaces_the_old_one_after_a_minute(environment, sent):
    client, db = environment
    request_code(client)
    again = request_code(client)
    assert again.status_code == 429 and 'seconds' in again.json()['detail']
    age(db, 'signup_codes', 'sent_at', 1)
    assert request_code(client).status_code == 201
    assert verify(client, sent[0][1]).status_code == 400, 'the first code no longer works'
    assert verify(client, sent[1][1]).status_code == 200


def test_at_most_five_codes_an_hour(environment, sent):
    client, db = environment
    for _ in range(5):
        assert request_code(client).status_code == 201
        age(db, 'signup_codes', 'sent_at', 1)
    assert request_code(client).status_code == 429
    age(db, 'signup_codes', 'window_start', 60)
    assert request_code(client).status_code == 201


def test_no_code_for_an_email_that_already_has_an_account(environment, sent):
    client, _ = environment
    first_sign_in(client, verified_by_google=True)
    response = request_code(client)
    assert response.status_code == 409 and sent == []


def test_verified_email_must_be_used_within_thirty_minutes(environment, sent):
    client, db = environment
    request_code(client)
    verify(client, sent[0][1])
    age(db, 'verified_emails', 'expires_at', 30)
    assert first_sign_in(client).status_code == 403


@pytest.mark.parametrize('email', ['', 'not-an-email', 'a@b', 'two@@example.com'])
def test_invalid_emails_are_rejected(environment, sent, email):
    client, _ = environment
    assert request_code(client, email).status_code == 422 and sent == []


def test_without_email_setup_the_server_says_so(environment, monkeypatch):
    client, _ = environment
    monkeypatch.delenv('SMTP_HOST', raising=False)
    monkeypatch.delenv('EMAIL_CODES_TO_LOG', raising=False)
    monkeypatch.delenv('BREVO_API_KEY', raising=False)
    signup_codes.get_settings.cache_clear()
    response = request_code(client)
    assert response.status_code == 503 and 'not set up' in response.json()['detail']


def test_one_network_cannot_send_codes_to_many_addresses(environment, sent):
    client, db = environment
    for n in range(signup_codes.MAX_SENDS_PER_IP_PER_HOUR):
        assert request_code(client, f'person{n}@example.com').status_code == 201
    blocked = request_code(client, 'one.more@example.com')
    assert blocked.status_code == 429 and 'network' in blocked.json()['detail']
    elsewhere = client.post('/auth/signup-code', json={'email': 'one.more@example.com'}, headers={'X-Forwarded-For': '203.0.113.9'})
    assert elsewhere.status_code == 201, 'another address still gets a code'
    db.signup_code_sends.update_many({}, {'$set': {'sent_at': signup_codes.now() - timedelta(minutes=61)}})
    assert request_code(client, 'later@example.com').status_code == 201, 'the limit resets after an hour'


def test_daily_cap_covers_every_address_and_network(environment, sent, monkeypatch):
    client, db = environment
    monkeypatch.setenv('SIGNUP_CODES_PER_DAY', '3')
    signup_codes.get_settings.cache_clear()
    for n in range(3):
        response = client.post('/auth/signup-code', json={'email': f'p{n}@example.com'}, headers={'X-Forwarded-For': f'198.51.100.{n}'})
        assert response.status_code == 201
    capped = client.post('/auth/signup-code', json={'email': 'p9@example.com'}, headers={'X-Forwarded-For': '198.51.100.99'})
    assert capped.status_code == 429 and len(sent) == 3, 'no email is sent once the daily cap is reached'


def test_a_failed_email_does_not_count_toward_the_limits(environment, monkeypatch):
    client, db = environment
    def fail(email, code):
        raise signup_codes.HTTPException(status_code=502, detail='down')
    monkeypatch.setattr(signup_codes, 'send_code_email', fail)
    assert request_code(client).status_code == 502
    assert db.signup_code_sends.count_documents({}) == 0


class FakeResponse:
    status = 201

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def use_brevo(monkeypatch, sender='AutoPlan <sender@example.com>'):
    monkeypatch.setenv('BREVO_API_KEY', 'test-brevo-key')
    monkeypatch.setenv('SMTP_FROM', sender)
    monkeypatch.delenv('SMTP_HOST', raising=False)
    signup_codes.get_settings.cache_clear()


def test_brevo_sends_the_code_over_https(environment, monkeypatch):
    import json as json_lib
    client, _ = environment
    use_brevo(monkeypatch)
    calls = []
    monkeypatch.setattr(signup_codes.urllib.request, 'urlopen',
                        lambda request, timeout, context: calls.append(request) or FakeResponse())
    assert request_code(client).status_code == 201
    [request] = calls
    assert request.full_url == 'https://api.brevo.com/v3/smtp/email'
    assert request.get_header('Api-key') == 'test-brevo-key'
    body = json_lib.loads(request.data)
    assert body['sender'] == {'name': 'AutoPlan', 'email': 'sender@example.com'}
    assert body['to'] == [{'email': EMAIL}]
    code = body['subject'].rsplit(' ', 1)[-1]
    assert len(code) == 6 and code in body['textContent'] and code in body['htmlContent']
    assert verify(client, code).status_code == 200


def test_brevo_failure_is_reported_and_no_code_is_kept(environment, monkeypatch):
    client, db = environment
    use_brevo(monkeypatch)

    def refuse(request, timeout, context):
        raise signup_codes.urllib.error.HTTPError(request.full_url, 401, 'Unauthorized', {}, None)
    monkeypatch.setattr(signup_codes.urllib.request, 'urlopen', refuse)
    response = request_code(client)
    assert response.status_code == 502 and 'could not be sent' in response.json()['detail']
    assert db.signup_codes.count_documents({}) == 0


def test_a_shortened_brevo_key_is_a_clear_error_not_a_crash(environment, monkeypatch):
    """Brevo's key list shows keys cut short with "…"; a key pasted from there used to crash the request (500 with
    no CORS headers, so the page said "Cannot reach AutoPlan")."""
    client, db = environment
    use_brevo(monkeypatch)
    monkeypatch.setenv('BREVO_API_KEY', 'xkeysib-abc12…')
    signup_codes.get_settings.cache_clear()
    calls = []
    monkeypatch.setattr(signup_codes.urllib.request, 'urlopen', lambda *args, **kwargs: calls.append(1))
    response = request_code(client)
    assert response.status_code == 503 and 'misconfigured' in response.json()['detail']
    assert calls == [] and db.signup_codes.count_documents({}) == 0


def test_any_unexpected_brevo_error_is_reported_not_crashed(environment, monkeypatch):
    client, db = environment
    use_brevo(monkeypatch)

    def explode(request, timeout, context):
        raise ValueError('something odd')
    monkeypatch.setattr(signup_codes.urllib.request, 'urlopen', explode)
    response = request_code(client)
    assert response.status_code == 502 and 'could not be sent' in response.json()['detail']
    assert db.signup_codes.count_documents({}) == 0
