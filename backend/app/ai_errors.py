"""Turns OpenAI rate-limit errors into messages that say what is actually wrong."""
from fastapi import HTTPException

# OpenAI answers 429 both for "slow down" and for "this account has no credits"; only the code tells them apart.
OUT_OF_CREDITS = {'insufficient_quota', 'credit_balance_exhausted', 'billing_hard_limit_reached'}


def out_of_credits(exc: Exception) -> bool:
    body = getattr(exc, 'body', None)
    details = body.get('error', body) if isinstance(body, dict) else {}
    values = {getattr(exc, 'code', None), getattr(exc, 'type', None)}
    if isinstance(details, dict):
        values |= {details.get('code'), details.get('type')}
    return bool(values & OUT_OF_CREDITS)


def rate_limit_error(exc: Exception, kept: str = '') -> HTTPException:
    """`kept` is appended to the message, e.g. " Your input was kept." """
    if out_of_credits(exc):
        return HTTPException(503, 'AI features are paused: the OpenAI account has run out of credits. '
                                  'Add credits in the OpenAI billing settings, then try again.' + kept)
    return HTTPException(429, 'The AI provider is busy (rate limit). Try again shortly.' + kept)
