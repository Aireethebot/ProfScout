# Unpublished instructor assignments

Some sections have an assigned instructor whose name is not printed on the
public schedule. ProfScout's normal sources, `content.osu.edu` and Barrett's
schedule, can both return no instructor for these sections.

The university's public PeopleSoft search still filters those sections by an
instructor's surname. On December 4, 2026, an exact search for Kelley, CSE,
Columbus, Spring 2027 returned classes 6561 and 10480 (CSE 2421) while both result
rows displayed "To be Announced." This relationship can recover assignments.
It does not independently reveal a first name or the instructor's role.

The source is [OSU's public class search](https://courses.erppub.osu.edu/psc/ps/EMPLOYEE/PUB/c/COMMUNITY_ACCESS.CLASS_SEARCH.GBL).
OSU documents the [instructor surname filter](https://it.osu.edu/student-information-system-sis/sis-room-class-scheduling/2-search-for-classes)
and the separate [Print setting for instructor names](https://it.osu.edu/student-information-system-sis/sis-room-class-scheduling/3-schedule-new-course).
BuckeyeRegi's creator describes the same approach. ProfScout obtains its matches
directly from OSU; no BuckeyeRegi pages or data are imported.

## Matching

`python scripts/fetch-instructors.py --term 1272 --subjects CSE` performs a bounded,
sequential import using Python's standard library. It requires no account,
password, saved browser session, or external Python packages.

1. Read all of the subject's sections in the selected term and the immediately
   preceding term present in ProfScout's course index, in catalog-number order.
2. Collect instructor identities from the live API. Include all named roles when
   checking surname ambiguity; only identities previously listed as primary
   instructors can supply assignments.
3. Search the public PeopleSoft form by exact surname, subject, term and Columbus
   campus, including open and closed classes. Use fresh server form state for
   every request. Never reuse another query's result or infer a match from times.
4. Apply a match only to an unpublished class number actually present in the
   current API response. Store its catalog number as an additional guard.

If two identities in the subject share the surname, neither is chosen. A new
instructor absent from recent API listings will remain unknown. Even a unique
recent identity is an inference: another person with that surname may exist
outside the candidate set, and the filter does not prove a primary teaching
role for this section. The interface labels these as **OSU surname match** and
explains the basis and check date in section details.

Published primary names take priority, followed by Barrett's primary listing,
then these matches. Recovered names use the same rating and historical grade
matching as other names. Course times, rooms and descriptions still come from
the live API; seats still come from Barrett. Name searches resolve the matched
course codes through the live API before filtering sections.

## Refresh and failure behavior

The workflow runs once per term. It refreshes CSE first, then subjects with the oldest checks,
within the time limit it is given. Larger subjects finish before the next begins. Manual runs
can select a term and subjects. Newest term selection follows the committed
course index, so the job follows the next registration term automatically.
Automatic rotation skips subjects successfully checked in the preceding twelve
hours; an explicit subject list always refreshes them. Queued jobs check out the
latest branch snapshot so they build on the previous run's changes.

A successful subject replaces its old assignments, including removing names
that no longer match. Malformed, capped, incomplete, or unavailable search
responses fail the subject and retain its previous data and original date.
A drop of over 40% in a subject with at least ten assignments is also refused.
Successful subjects are saved even if another fails. The site ignores checks
older than 300 days, from when a term is listed to when it ends, and can retry a failed file download during the session.
