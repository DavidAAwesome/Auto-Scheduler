"""Timetable images: the model's transcription (blocks per day column) becomes weekly events in code.
Readings are modelled on two real timetables: a printable template with 15-minute rows and no printed times, and a
university schedule screenshot whose blocks print their own times. No network: the model call is replaced."""
import base64

import httpx
import openai
import pytest

from app import plan_extraction
from app.ai_errors import out_of_credits, rate_limit_error
from app.config import get_settings
from app.plan_drafts import review_draft
from app.plan_extraction import ImageReading, LlmBlock, LlmColumn, column_weekday, reading_drafts
from schedule_fixtures import NOW, setup_user
from test_plan_extraction import NY, PNG

HEADERS = ['MON', 'TUE', 'WED', 'THUR', 'FRI', 'SAT', 'SUN']


def block(day, lines, grid=(None, None), printed=(None, None), title=None, location=None, kind=None):
    """(column, block). `day` is a weekday number, or a header that is not a day ("Time", "Name")."""
    return day, LlmBlock(lines=lines, printedStart=printed[0], printedEnd=printed[1], gridStart=grid[0],
                         gridEnd=grid[1], title=title if title is not None else lines[0], location=location,
                         eventKind=kind)


def column(header, weekday, blocks=()):
    return LlmColumn(header=header, weekday=weekday, date=None, blocks=list(blocks))


def reading(blocks, start=None, until=None, items=()):
    """Blocks listed under their own day column, as the model is asked to read them."""
    columns: dict = {}
    for day, entry in blocks:
        columns.setdefault(day, []).append(entry)
    return ImageReading(
        layout='weekly_grid', timeAxis='6 AM to 12 PM, one row per 15 minutes',
        columns=[column(HEADERS[day], day, entries) if isinstance(day, int) else column(day, None, entries)
                 for day, entries in columns.items()],
        items=list(items), repeatStartDate=start, repeatUntil=until, notes=[])


def by_title(drafts):
    return {d.title: d for d in drafts}


# A template grid: hours labelled once, 15-minute rows, coloured blocks with the text spread over two rows.
TEMPLATE = reading([
    *(block(day, ['Breakfast'], ('06:30', '06:45')) for day in range(5)),
    *(block(day, ['MATH 101', 'Rm 215, MB'], ('07:30', '08:30'), title='MATH 101', location='Rm 215, MB', kind='Class')
      for day in (0, 2, 4)),
    *(block(day, ['BIOLOGY', 'Rm 214, SB'], ('09:00', '10:00'), title='BIOLOGY', location='Rm 214, SB', kind='Class')
      for day in (0, 2, 4)),
    *(block(day, ['ENGLISH 101', 'Rm 100, FLM'], ('09:00', '10:30'), title='ENGLISH 101', location='Rm 100, FLM')
      for day in (1, 3)),
    *(block(day, ['► to campus'], ('07:15', '07:30'), title='to campus', kind='Other') for day in (0, 2, 4)),
    *(block(day, ['► to campus'], ('08:45', '09:00'), title='to campus', kind='Other') for day in (1, 3)),
    block(0, ['Weekly Planning'], ('08:30', '09:00'), kind='Other'),
])


def test_a_template_grid_becomes_one_weekly_event_per_class_with_times_from_the_grid():
    drafts = reading_drafts(TEMPLATE, NOW.date())
    titles = [d.title for d in drafts]
    assert titles.count('to campus') == 2  # different times on Mon/Wed/Fri and Tue/Thu stay separate events
    events = by_title(drafts)
    math = events['MATH 101']
    assert (math.kind, math.eventKind, math.location) == ('fixed_event', 'Class', 'Rm 215, MB')
    assert (math.start, math.end, math.repeat.weekdays, math.date) == (7 * 60 + 30, 8 * 60 + 30, [0, 2, 4], None)
    assert events['Breakfast'].repeat.weekdays == [0, 1, 2, 3, 4] and events['Breakfast'].end == 6 * 60 + 45
    assert events['ENGLISH 101'].eventKind == 'Class'  # a course code, though the model gave no kind
    assert events['Weekly Planning'].repeat.weekdays == [0]
    # Monday first, then by time: the order the timetable reads in.
    assert titles[:3] == ['Breakfast', 'to campus', 'MATH 101']
    # Semester dates are not on the image, so review asks for them; the times need no AM/PM question.
    issues = {i.field for i in review_draft(math, NOW, NY).issues if i.blocking}
    assert issues == {'repeat.startDate', 'repeat.until'}


def test_printed_times_win_over_the_grid_and_section_numbers_leave_the_title():
    drafts = by_title(reading_drafts(reading([
        # Printed 8:00-9:20, but the model put the bottom edge on the 9:30 line.
        block(0, ['ICSI 571 - 0002', 'Lecture', '8:00AM - 9:20AM', 'Massry Schl of', 'Business B012'], ('08:00', '09:30'),
              ('08:00', '09:20'), title='ICSI 571 - 0002 Lecture', location='Massry Schl of Business B012', kind='Class'),
        block(2, ['ICSI 571 - 0002', 'Lecture', '8:00AM - 9:20AM'], ('08:00', '09:20'), ('08:00', '09:20'),
              title='ICSI 571 Lecture', location='Massry Schl of Business B012', kind='Class'),
        # The model missed the printed times, but they are in the text.
        *(block(day, ['Esports Arena', 'Job Student', 'Assistant', '2:45PM -', '6:30PM Arena'], ('14:40', '18:35'),
                title='Esports Arena Student Assistant', location='Arena', kind='Other') for day in (0, 2)),
        *(block(day, ['ICSI 518 - 0006', 'Lecture', '9:00AM - 10:20AM', 'Humanities 039'], ('09:00', '10:20'),
                ('09:00', '10:20'), title='ICSI 518 Lecture', location='Humanities 039', kind='Class') for day in (1, 3)),
        block(2, ['ICSI 518 - L003', 'Laboratory', '10:35AM - 11:30AM', 'Social Science 131'], ('10:35', '11:30'),
              ('10:35', '11:30'), title='ICSI 518 Lab', location='Social Science 131', kind='Class'),
        block(1, ['Lecture Center Job', 'ICSI 207', '3:00PM - 9:00PM', 'Library B014-15'], ('15:00', '21:00'),
              ('15:00', '21:00'), title='Lecture Center Job', location='Library B014-15', kind='Other'),
    ]), NOW.date()))
    lecture = drafts['ICSI 571 Lecture']
    assert (lecture.start, lecture.end, lecture.repeat.weekdays) == (8 * 60, 9 * 60 + 20, [0, 2])
    job = drafts['Esports Arena Student Assistant']
    assert (job.start, job.end, job.repeat.weekdays, job.eventKind) == (14 * 60 + 45, 18 * 60 + 30, [0, 2], 'Other')
    assert drafts['ICSI 518 Lecture'].repeat.weekdays == [1, 3]
    assert (drafts['ICSI 518 Lab'].start, drafts['ICSI 518 Lab'].repeat.weekdays) == (10 * 60 + 35, [2])
    assert drafts['Lecture Center Job'].end == 21 * 60
    assert 'Massry' in lecture.location and lecture.sourceText.startswith('ICSI 571 - 0002 · Lecture')


@pytest.mark.parametrize('header, model_weekday, weekday', [
    ('THUR', 4, 3),  # the header wins when the model miscounts (e.g. counting from Sunday)
    ('Wednesday\nAug 26', 3, 2), ('Sun', 0, 6), ('R', None, 3), ('M', None, 0),
    ('S', 5, 5),  # one letter that could be Saturday or Sunday: the model's reading stands
    ('Time', None, None), ('Notes', 9, None),
])
def test_each_column_takes_its_weekday_from_the_printed_header(header, model_weekday, weekday):
    assert column_weekday(column(header, model_weekday)) == weekday


def test_a_block_counts_only_for_the_column_it_is_listed_under():
    # Monday and Wednesday list the job; Tuesday, between them, lists only its own block.
    drafts = by_title(reading_drafts(reading([
        block(0, ['Esports Arena', '2:45PM - 6:30PM'], title='Esports Arena'),
        block(1, ['Lecture Center Job', '3:00PM - 9:00PM'], title='Lecture Center Job'),
        block(2, ['Esports Arena', '2:45PM - 6:30PM'], title='Esports Arena'),
    ]), NOW.date()))
    assert drafts['Esports Arena'].repeat.weekdays == [0, 2]
    assert drafts['Lecture Center Job'].repeat.weekdays == [1]


def test_term_dates_given_with_the_image_make_the_classes_ready_to_add():
    drafts = reading_drafts(reading([block(day, ['MATH 101'], ('07:30', '08:30'), kind='Class') for day in (0, 2)],
                                    start='2026-08-24', until='2026-12-11'), NOW.date())
    assert len(drafts) == 1
    assert (drafts[0].repeat.startDate, drafts[0].repeat.until) == ('2026-08-24', '2026-12-11')
    assert review_draft(drafts[0], NOW, NY).ready


def test_unreadable_edges_and_blocks_outside_the_day_columns_are_never_guessed():
    drafts = reading_drafts(reading([
        block(4, ['Study'], ('08:30', None)),  # bottom edge not readable
        block(1, ['Gym'], ('18:00', '17:00')),  # ends before it starts
        block('Time', ['8:00AM'], ('08:00', '09:00')),  # the time axis is not a day column
        block(0, ['', ''], (None, None), title=''),  # an empty cell
    ]), NOW.date())
    assert [d.title for d in drafts] == ['Gym', 'Study']
    for draft in drafts:
        assert draft.end is None and 'end' in draft.unreadable
        assert any(i.field == 'end' and i.blocking for i in review_draft(draft, NOW, NY).issues)


def test_assignments_on_the_image_are_kept_alongside_the_classes():
    from test_plan_extraction import flexible_item
    drafts = reading_drafts(reading([block(0, ['MATH 101'], ('07:30', '08:30'), kind='Class')],
                                    items=[flexible_item([])]), NOW.date())
    assert [(d.id, d.kind, d.title) for d in drafts] == [('d1', 'task', 'Essay'), ('d2', 'fixed_event', 'MATH 101')]


@pytest.fixture
def with_vision_model(monkeypatch):
    monkeypatch.setenv('OPENAI_API_KEY', 'sk-test-not-real')
    monkeypatch.setenv('OPENAI_VISION_MODEL', 'gpt-vision-test')
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def test_images_are_read_with_the_vision_model_and_the_timetable_instructions(environment, monkeypatch, with_vision_model):
    client, _ = environment
    setup_user(client, monkeypatch)
    seen = {}

    def fake_parse(inputs, schema, model):
        seen.update(inputs=inputs, schema=schema, model=model)
        return TEMPLATE
    monkeypatch.setattr(plan_extraction, '_parse', fake_parse)
    image = {'mediaType': 'image/png', 'dataBase64': base64.b64encode(PNG).decode(), 'name': 'schedule.png'}
    response = client.post('/plan/interpret', json={'text': 'my fall classes', 'image': image, 'batchId': 'img1'})
    assert response.status_code == 200, response.text
    assert (seen['schema'], seen['model']) == (ImageReading, 'gpt-vision-test')
    assert 'gridStart' in seen['inputs'][0]['content'] and seen['inputs'][-1]['content'][0]['text'] == 'my fall classes'
    titles = [v['draft']['title'] for v in response.json()['drafts']]
    assert 'MATH 101' in titles and len(titles) == len(set(titles)) + 1  # only "to campus" appears twice


def test_text_keeps_using_the_chat_model(monkeypatch, with_vision_model):
    seen = {}
    monkeypatch.setattr(plan_extraction, '_parse', lambda inputs, schema, model: seen.update(model=model) or
                        plan_extraction.Extraction(items=[], notes=[]))
    plan_extraction.extract_with_model('Essay 2h due Friday', None, NOW, NY, [])
    assert seen['model'] == get_settings().openai_model


def openai_429(body):
    response = httpx.Response(429, json=body, request=httpx.Request('POST', 'https://api.openai.com/v1/responses'))
    return openai.RateLimitError('429', response=response, body=body.get('error', body))


def test_an_empty_ai_account_is_reported_as_out_of_credits_not_busy():
    empty = openai_429({'error': {'message': 'You have no credits remaining.', 'type': 'insufficient_quota',
                                  'code': 'credit_balance_exhausted'}})
    busy = openai_429({'error': {'message': 'Rate limit reached', 'type': 'requests', 'code': 'rate_limit_exceeded'}})
    assert out_of_credits(empty) and not out_of_credits(busy)
    error = rate_limit_error(empty, ' Your input was kept.')
    assert error.status_code == 503 and 'run out of credits' in error.detail and error.detail.endswith('kept.')
    assert rate_limit_error(busy).status_code == 429
