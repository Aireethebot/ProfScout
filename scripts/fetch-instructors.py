#!/usr/bin/env python3
"""Recover unpublished assignments through OSU's public PeopleSoft surname search.

No login or third-party course data. Each successful subject replaces its previous
snapshot; failed subjects keep their original date. Run without arguments nightly
to refresh CSE first, then the oldest subjects, within a bounded time budget.
"""
import argparse
from collections import defaultdict
from datetime import datetime, timezone
from html.parser import HTMLParser
import http.cookiejar
import json
from pathlib import Path
import re
import ssl
import time
import urllib.parse
import urllib.request
import urllib.error

ROOT = Path(__file__).resolve().parents[1]
URL = 'https://courses.erppub.osu.edu/psc/ps/EMPLOYEE/PUB/c/COMMUNITY_ACCESS.CLASS_SEARCH.GBL'
API = 'https://content.osu.edu/v2/classes/search'
OUTPUT = ROOT / 'data/instructors.json'
TERM = 'CLASS_SRCH_WRK2_STRM$35$'
CAMPUS = 'SSR_CLSRCH_WRK_CAMPUS$0'
SUBJECT = 'SSR_CLSRCH_WRK_SUBJECT_SRCH$1'
LAST_NAME = 'SSR_CLSRCH_WRK_LAST_NAME$8'
EXPAND = 'DERIVED_CLSRCH_SSR_EXPAND_COLLAPS$149$$2'
SEARCH = 'CLASS_SRCH_WRK2_SSR_PB_CLASS_SRCH'


class Page(HTMLParser):
    """Only successful form controls, visible text, and actual section links."""
    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.fields, self.ids, self.classes, self.text, self.view_all = {}, set(), set(), [], []
        self.select = self.option = self.capture = None
        self.ignored = 0
        self.feed(html)

    def handle_starttag(self, tag, pairs):
        attrs = dict(pairs)
        ident, name = attrs.get('id', ''), attrs.get('name')
        self.ids.add(ident)
        if tag in ('script', 'style'):
            self.ignored += 1
        if tag == 'input' and name:
            kind = attrs.get('type', 'text').lower()
            if kind not in ('button', 'submit', 'image') and (kind not in ('checkbox', 'radio') or 'checked' in attrs):
                self.fields[name] = attrs.get('value', '')
        if tag == 'select' and name:
            self.select = name
        if tag == 'option' and self.select:
            value = attrs.get('value', '')
            if self.select not in self.fields or 'selected' in attrs:
                self.fields[self.select] = value
        if tag == 'a' and re.fullmatch(r'MTG_CLASS_NBR\$\d+', ident):
            self.capture = []
        if tag == 'a' and 'view all' in attrs.get('title', '').lower() and '$hviewall$' in ident:
            self.view_all.append(ident)

    def handle_endtag(self, tag):
        if tag in ('script', 'style'):
            self.ignored = max(0, self.ignored - 1)
        if tag == 'select':
            self.select = None
        if tag == 'a' and self.capture is not None:
            value = ''.join(self.capture).strip()
            if value.isdigit():
                self.classes.add(value)
            self.capture = None

    def handle_data(self, data):
        if not self.ignored:
            self.text.append(data)
        if self.capture is not None:
            self.capture.append(data)

    @property
    def visible(self):
        return ' '.join(' '.join(self.text).split())


class Client:
    def __init__(self, delay=0.25):
        context = ssl.create_default_context()
        context.load_verify_locations(str(ROOT / 'scripts/certs/ssl-com-tls-issuing-rsa-r1.pem'))
        self.opener = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
            urllib.request.HTTPSHandler(context=context))
        self.delay = delay

    def fetch(self, url, data=None):
        time.sleep(self.delay)
        req = urllib.request.Request(url, data=urllib.parse.urlencode(data).encode() if data is not None else None,
                                     headers={'User-Agent': 'ProfScout-instructors/1.0 (+https://github.com/Aireethebot/ProfScout)'})
        with self.opener.open(req, timeout=40) as response:
            return response.read().decode('utf-8', errors='strict')

    def courses(self, term, subject):
        result = []
        for page in range(1, 51):
            params = dict(q='', subject=subject.lower(), campus='col', term=term, p=page, sort='catalogNumber')
            data = json.loads(self.fetch(API + '?' + urllib.parse.urlencode(params))).get('data', {})
            if not isinstance(data.get('courses'), list) or not isinstance(data.get('totalPages'), int):
                raise ValueError('OSU returned malformed class search data')
            if data['totalPages'] > 50:
                raise ValueError('OSU class search exceeded the page cap')
            result.extend(data['courses'])
            if page >= data['totalPages']:
                return result
        raise ValueError('OSU class search did not finish')

    def search_surname(self, term, subject, surname):
        for attempt in range(2):
            try:
                return self._search_surname(term, subject, surname)
            except (urllib.error.URLError, TimeoutError) as error:
                if attempt:
                    raise
                delay = 2
                if isinstance(error, urllib.error.HTTPError):
                    if error.code < 500 and error.code not in (408, 429):
                        raise
                    retry_after = error.headers.get('Retry-After', '')
                    if retry_after.isdigit():
                        if int(retry_after) > 60:
                            raise
                        delay = max(delay, int(retry_after))
                time.sleep(delay)

    def _search_surname(self, term, subject, surname):
        # A new session for each query avoids stale PeopleSoft form state after
        # an empty result/modal. Every POST uses the current server state token.
        client = Client(self.delay)
        page = Page(client.fetch(URL))
        if EXPAND not in page.ids or TERM not in page.fields:
            raise ValueError('PeopleSoft search form changed or is unavailable')
        fields = dict(page.fields)
        fields.update({TERM: term, CAMPUS: 'COL', SUBJECT: subject,
                       'SSR_CLSRCH_WRK_SSR_OPEN_ONLY$chk$4': 'N', 'ICAction': EXPAND})
        fields.pop('SSR_CLSRCH_WRK_SSR_OPEN_ONLY$4', None)
        page = Page(client.fetch(URL, fields))
        if LAST_NAME not in page.fields or page.fields.get(TERM) != term or page.fields.get(SUBJECT) != subject:
            raise ValueError('PeopleSoft did not accept the requested term/subject')
        fields = dict(page.fields)
        fields.update({LAST_NAME: surname, 'SSR_CLSRCH_WRK_SSR_EXACT_MATCH2$8': 'E', 'ICAction': SEARCH})
        page = Page(client.fetch(URL, fields))
        for _ in range(50):
            if not page.view_all:
                break
            fields = dict(page.fields, ICAction=page.view_all[0])
            page = Page(client.fetch(URL, fields))
        return result_classes(page)


def result_classes(page):
    text = page.visible
    if 'no classes found' in text.lower() or 'search returns no results' in text.lower():
        return set()
    count = re.search(r'(\d+) class section\(s\) found', text)
    if not count or int(count[1]) != len(page.classes):
        raise ValueError('PeopleSoft result is incomplete, capped, or unrecognized')
    return page.classes


def surname_of(name):
    parts = str(name or '').strip().split()
    while parts and parts[-1].lower().rstrip('.') in ('jr', 'sr', 'ii', 'iii', 'iv'):
        parts.pop()
    return parts[-1] if len(parts) >= 2 else None


def collect_candidates(entries):
    """Keep all named roles to detect ambiguity, but only resolve known PIs."""
    people = {}
    for entry in entries:
        for section in entry.get('sections', []):
            for meeting in section.get('meetings', []):
                for person in meeting.get('instructors', []):
                    name, email = person.get('displayName'), person.get('email')
                    surname = surname_of(name)
                    if not surname:
                        continue
                    key = email.lower() if email else ' '.join(name.lower().split())
                    found = people.setdefault(key, dict(name=name.strip(), email=email, surname=surname, primary=False))
                    found['primary'] |= person.get('role') == 'PI'
    groups = defaultdict(list)
    for person in people.values():
        groups[person['surname'].casefold()].append(person)
    return groups


def missing_sections(entries, subject):
    missing = {}
    for entry in entries:
        course = entry.get('course', {})
        if course.get('subject') != subject:
            continue
        for section in entry.get('sections', []):
            people = [p for m in section.get('meetings', []) for p in m.get('instructors', [])]
            if not any(p.get('role') == 'PI' and (p.get('displayName') or '').strip() for p in people):
                missing[str(section['classNumber'])] = str(course['catalogNumber'])
    return missing


def snapshot_subject(client, term, subject, candidate_terms, previous=None):
    current = client.courses(term, subject)
    if not current:
        raise ValueError('no current courses; refusing to replace a subject with an empty API response')
    missing = missing_sections(current, subject)
    entries = list(current)
    for older in candidate_terms:
        if older != term:
            entries.extend(client.courses(older, subject))
    groups = collect_candidates(entries)
    sections, searched, ambiguous = {}, 0, 0
    for surname, candidates in sorted(groups.items()):
        if not missing:
            break
        # An exact surname search cannot establish a first name. Do not pick
        # between two people, attach a different Lee's rating, or promote a TA.
        if len(candidates) != 1:
            ambiguous += 1
            continue
        person = candidates[0]
        if not person['primary']:
            continue
        matches = client.search_surname(term, subject, person['surname'])
        searched += 1
        for number in sorted(matches & missing.keys()):
            row = sections.setdefault(number, dict(catalogNumber=missing[number], people=[]))
            row['people'].append({k: person[k] for k in ('name', 'email', 'surname')})
        if searched % 20 == 0:
            print(f'{term} {subject}: {searched} surnames checked, {len(sections)} sections matched', flush=True)
    old_count = len((previous or {}).get('sections', {}))
    if old_count >= 10 and len(sections) < old_count * 0.6:
        raise ValueError(f'matches fell from {old_count} to {len(sections)}; keeping previous snapshot')
    return dict(checkedAt=datetime.now(timezone.utc).isoformat(timespec='seconds'),
                candidateTerms=candidate_terms, candidates=sum(map(len, groups.values())),
                surnamesSearched=searched, ambiguousSurnames=ambiguous,
                unpublishedSections=len(missing), sections=sections)


def save(data, path=OUTPUT):
    temporary = path.with_suffix('.tmp')
    temporary.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    temporary.replace(path)


def refresh_subjects(offered, subjects, attempts, requested=None, now=None):
    if requested:
        return requested
    now = now or datetime.now(timezone.utc)
    def recent(subject):
        try:
            age = (now - datetime.fromisoformat(subjects[subject]['checkedAt'])).total_seconds()
            return -60 <= age < 12 * 3600
        except (KeyError, TypeError, ValueError):
            return False
    return sorted((s for s in offered if not recent(s)), key=lambda s: (
        s != 'CSE', attempts.get(s, subjects.get(s, {}).get('checkedAt', '')), s))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--term', help='Defaults to the newest term in ProfScout’s course index')
    parser.add_argument('--subjects', nargs='+', help='Default: CSE, then the oldest subjects first')
    parser.add_argument('--max-minutes', type=float, default=45)
    args = parser.parse_args()
    catalog = json.loads((ROOT / 'data/courses.json').read_text(encoding='utf-8'))['terms']
    term = args.term or max(catalog)
    if term not in catalog:
        raise ValueError('term is not present in ProfScout’s course index')
    data = json.loads(OUTPUT.read_text(encoding='utf-8')) if OUTPUT.exists() else dict(version=1, source=URL, terms={})
    subjects = data['terms'].setdefault(term, {})
    attempts = data.setdefault('attempts', {}).setdefault(term, {})
    offered = {s['code'] for s in catalog[term]['subjects']}
    requested = refresh_subjects(offered, subjects, attempts, args.subjects)
    older = sorted((t for t in catalog if t < term), reverse=True)[:1]
    candidate_terms = older + [term]
    start, failures = time.monotonic(), []
    for subject in requested:
        if time.monotonic() - start > args.max_minutes * 60:
            print('Time budget reached; remaining subjects continue next run.', flush=True)
            break
        if subject not in offered:
            raise ValueError(f'unknown subject {subject}')
        print(f'Checking {term} {subject}', flush=True)
        try:
            subjects[subject] = snapshot_subject(Client(), term, subject, candidate_terms, subjects.get(subject))
            save(data)
            print(f"Saved {term} {subject}: {len(subjects[subject]['sections'])} recovered sections", flush=True)
        except Exception as error:
            failures.append(subject)
            print(f'::warning::{term} {subject}: {error}; previous snapshot retained', flush=True)
        # Failed subjects rotate too, so one unavailable department cannot
        # indefinitely prevent the rest of the university from being checked.
        attempts[subject] = datetime.now(timezone.utc).isoformat(timespec='seconds')
        save(data)
    if failures:
        raise SystemExit('Failed subjects: ' + ', '.join(failures))


if __name__ == '__main__':
    main()
