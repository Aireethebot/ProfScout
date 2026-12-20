import importlib.util
from pathlib import Path
import unittest

path = Path(__file__).resolve().parents[1] / 'scripts/fetch-instructors.py'
spec = importlib.util.spec_from_file_location('instructors', path)
job = importlib.util.module_from_spec(spec)
spec.loader.exec_module(job)


def course(people, number='6561', catalog='2421'):
    return {'course': {'subject': 'CSE', 'catalogNumber': catalog}, 'sections': [
        {'classNumber': number, 'meetings': [{'instructors': people}]}]}


class InstructorImport(unittest.TestCase):
    def test_successful_form_controls_and_actual_class_links(self):
        page = job.Page('''<input name="ICStateNum" value="2">
          <input type="button" name="SEARCH" value="Search">
          <input type="checkbox" name="openOnly" value="Y">
          <select name="term"><option value="1268">Autumn</option>
          <option selected value="1272">Spring</option></select>
          <script>9 class section(s) found</script>
          <div>2 class section(s) found</div>
          <a id="MTG_CLASS_NBR$0">6561</a><a id="MTG_CLASS_NBR$1">10480</a>
          <a id="MTG_CLASSNAME$0">0060-LEC</a>''')
        self.assertEqual(page.fields, {'ICStateNum': '2', 'term': '1272'})
        self.assertEqual(job.result_classes(page), {'6561', '10480'})

    def test_capped_partial_or_error_response_is_never_a_successful_empty_search(self):
        for html in ['<p>Session expired</p>', '<p>301 class section(s) found</p>',
                     '<p>2 class section(s) found</p><a id="MTG_CLASS_NBR$0">6561</a>']:
            with self.assertRaises(ValueError): job.result_classes(job.Page(html))
        self.assertEqual(job.result_classes(job.Page('<p>The search returns no results.</p>')), set())

    def test_unique_identity_and_primary_role_are_required(self):
        current = [course([{'displayName': None, 'role': 'PI'}])]
        previous = [course([
            {'displayName': 'Jaimie L F Kelley', 'email': 'kelley.530@osu.edu', 'role': 'PI'},
            {'displayName': 'Alex Lee', 'email': 'lee.1@osu.edu', 'role': 'PI'},
            {'displayName': 'Rubao Lee', 'email': 'lee.11875@osu.edu', 'role': 'PI'},
            {'displayName': 'Taylor Jones', 'email': 'jones.1@osu.edu', 'role': 'TA'},
        ])]
        class FakeClient:
            def courses(self, term, subject): return current if term == '1272' else previous
            def search_surname(self, term, subject, surname):
                self_test.assertEqual((term, subject, surname), ('1272', 'CSE', 'Kelley'))
                return {'6561', '9999'}
        self_test = self
        out = job.snapshot_subject(FakeClient(), '1272', 'CSE', ['1268', '1272'])
        self.assertEqual(out['surnamesSearched'], 1)
        self.assertEqual(out['ambiguousSurnames'], 1)
        self.assertEqual(set(out['sections']), {'6561'})
        self.assertEqual(out['sections']['6561']['people'][0]['name'], 'Jaimie L F Kelley')
        self.assertEqual(out['sections']['6561']['catalogNumber'], '2421')

    def test_published_names_and_foreign_subjects_are_not_missing(self):
        published = course([{'displayName': 'Published Teacher', 'role': 'PI'}])
        self.assertEqual(job.missing_sections([published], 'CSE'), {})
        self.assertEqual(job.missing_sections([course([])], 'MATH'), {})

    def test_suffixes_do_not_turn_into_surnames(self):
        self.assertEqual(job.surname_of('Royce Alan West Jr.'), 'West')
        self.assertEqual(job.surname_of('Paolo Bucci'), 'Bucci')
        self.assertIsNone(job.surname_of(None))

    def test_rotation_skips_recent_checks_and_retries_failed_subjects_in_order(self):
        now = job.datetime(2026, 12, 4, 21, tzinfo=job.timezone.utc)
        records = {'CSE': {'checkedAt': '2026-12-04T20:55:00+00:00'},
                   'MATH': {'checkedAt': '2026-12-01T20:55:00+00:00'}}
        attempts = {'ACCAD': '2026-12-04T20:55:00+00:00'}
        self.assertEqual(job.refresh_subjects(['MATH', 'CSE', 'ACCAD', 'ART'], records, attempts, now=now),
                         ['ART', 'MATH', 'ACCAD'])
        self.assertEqual(job.refresh_subjects(['CSE'], records, attempts, ['CSE'], now=now), ['CSE'])


if __name__ == '__main__':
    unittest.main()
