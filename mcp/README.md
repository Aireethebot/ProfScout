# ProfScout for AI agents

An MCP server that gives an agent (Claude Code, Codex, anything that speaks MCP) everything ProfScout knows, so it can plan an Ohio State schedule for you.

It runs ProfScout's own code from `js/`, so names, seats and grades match the site exactly.

| Tool | What it answers |
| --- | --- |
| `finder_terms` | Which terms are published. The newest is the default everywhere. |
| `finder_search` | "Which classes cover machine learning?" Courses with open seats and instructors. |
| `finder_course` | One course: prereqs, every section's days, times, room, real seat counts, this week's enrollment change, and each instructor's rating and grade history in that course. |
| `finder_instructor` | One instructor: RateMyProfessors rating, grades in a subject, and term-by-term grades in a course. |
| `finder_schedule` | The best conflict-free schedules for a list of courses, with linked labs and recitations, busy times, earliest and latest times, and ranking by seats, rating, start and end times and gaps. |

Where the data comes from:
- Sections, times, rooms and instructors: Ohio State's class API, live.
- Seats: Barrett's schedule, refreshed daily around registration and weekly otherwise (Ohio State's own per-section seat numbers are wrong).
- Ratings: RateMyProfessors, refreshed once a term. About a third of instructors have one.
- Grades: every Columbus class from Spring 2018 to Spring 2026, from public records request 27-0272.

## Set it up

Needs Node 18 or newer.

```text
git clone https://github.com/Aireethebot/ProfScout.git
cd ProfScout/mcp && npm install && cd ../..
claude mcp add -s user finder -- node <full path>/ProfScout/mcp/server.mjs
```

Restart Claude Code, then ask things like:

- "Build me a Spring schedule with CSE 2421, CSE 2331 and MATH 3345, nothing before 10, Fridays free."
- "Who's the easiest grader for CSE 2231, going by the last few years?"
- "Which ML classes still have seats?"

By default it reads ProfScout's data from the live site, so it is as fresh as the site. Set `FINDER_DATA=local` to read this checkout's `data/` instead.
