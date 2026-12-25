// The client is only tested for the request it builds and the errors it turns
// responses into. fetch is replaced, so nothing here touches the network.

import test from "node:test";
import assert from "node:assert/strict";

import { ApiError, fetchTerms, searchClasses, searchAllPages, termCodeFor, defaultTerm, GEN_CATEGORIES } from "../js/api.js";

/** Record every request and answer each with the given body. */
function capture(body, init = {}) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(new URL(String(url)));
    return {
      ok: init.ok ?? true,
      status: init.status ?? 200,
      json: async () => {
        if (init.badJson) throw new SyntaxError("Unexpected token");
        return typeof body === "function" ? body(calls.length) : body;
      },
    };
  };
  return calls;
}

const original = globalThis.fetch;
test.afterEach(() => { globalThis.fetch = original; });

const searchBody = { data: { totalItems: 2, totalPages: 1, courses: [{ course: { subject: "CSE" }, sections: [] }] } };

// Regression. Upstream dereferences q without checking it exists, so
// leaving it off returns a 500 rather than an unfiltered search.
test("regression #12: an empty query still sends q=", () => {
  const cases = ["", null, undefined];
  return Promise.all(
    cases.map(async (q) => {
      const calls = capture(searchBody);
      await searchClasses({ q, term: "1268" });
      const url = calls[0];
      assert.ok(url.searchParams.has("q"), `q is missing for ${JSON.stringify(q)}`);
      assert.equal(url.searchParams.get("q"), "");
      assert.ok(url.search.includes("q="), url.search);
    })
  );
});

test("searchClasses sends the campus, term and page alongside the query", async () => {
  const calls = capture(searchBody);
  await searchClasses({ q: "CSE 2221", term: "1268", page: 3 });
  const url = calls[0];
  assert.equal(url.origin + url.pathname, "https://content.osu.edu/v2/classes/search");
  assert.equal(url.searchParams.get("q"), "CSE 2221");
  assert.equal(url.searchParams.get("campus"), "col");
  assert.equal(url.searchParams.get("term"), "1268");
  assert.equal(url.searchParams.get("p"), "3");
});

test("searchClasses defaults to page one and reports the totals", async () => {
  capture(searchBody);
  const result = await searchClasses({ q: "CSE", term: "1268" });
  assert.equal(result.page, 1);
  assert.equal(result.totalItems, 2);
  assert.equal(result.courses.length, 1);
});

test("searchClasses refuses to search without a term", async () => {
  capture(searchBody);
  await assert.rejects(() => searchClasses({ q: "CSE" }), ApiError);
});

test("an error status becomes a readable ApiError carrying the status", async () => {
  capture(searchBody, { ok: false, status: 503 });
  await assert.rejects(
    () => searchClasses({ q: "", term: "1268" }),
    (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 503);
      assert.match(err.message, /503/);
      return true;
    }
  );
});

test("a body that is not JSON becomes an ApiError", async () => {
  capture(searchBody, { badJson: true });
  await assert.rejects(() => searchClasses({ q: "", term: "1268" }), ApiError);
});

test("a body with no data envelope becomes an ApiError", async () => {
  capture({ error: "nope" });
  await assert.rejects(() => searchClasses({ q: "", term: "1268" }), ApiError);
});

test("a failed connection becomes an ApiError rather than a TypeError", async () => {
  globalThis.fetch = async () => { throw new TypeError("fetch failed"); };
  await assert.rejects(
    () => searchClasses({ q: "", term: "1268" }),
    (err) => {
      assert.ok(err instanceof ApiError);
      assert.match(err.message, /Could not reach/);
      return true;
    }
  );
});

test("an abort becomes the timeout message", async () => {
  globalThis.fetch = async () => {
    const err = new Error("aborted");
    err.name = "AbortError";
    throw err;
  };
  await assert.rejects(
    () => searchClasses({ q: "", term: "1268" }),
    (err) => {
      assert.match(err.message, /taking too long/);
      return true;
    }
  );
});

test("fetchTerms keeps only real terms and sorts them newest first", async () => {
  capture({
    data: {
      data: [
        { strm: 1262, descr: "Spring 2026", startDate: "2026-01-05", endDate: "2026-04-24" },
        { descr: "Broken row with no strm" },
        { strm: 1268, descr: "Autumn 2026" },
        { strm: 1264 },
      ],
    },
  });
  const terms = await fetchTerms();
  assert.deepEqual(terms.map((t) => t.code), ["1268", "1264", "1262"]);
  assert.equal(terms[2].name, "Spring 2026");
  assert.equal(terms[1].name, "1264", "a term with no description falls back to its code");
  assert.equal(terms[0].startDate, null);
});

test("termCodeFor derives the strm code from the month", () => {
  assert.equal(termCodeFor(new Date("2026-03-01T12:00:00Z")), "1262");
  assert.equal(termCodeFor(new Date("2026-06-01T12:00:00Z")), "1264");
  assert.equal(termCodeFor(new Date("2026-08-18T12:00:00Z")), "1268");
  assert.equal(termCodeFor(new Date("2026-04-30T12:00:00Z")), "1262", "April is still spring");
  assert.equal(termCodeFor(new Date("2026-07-31T12:00:00Z")), "1264", "July is still summer");
  assert.equal(termCodeFor(new Date("2027-01-05T12:00:00Z")), "1272");
});

test("defaultTerm picks today's term when it is searchable", () => {
  const terms = [{ code: "1268" }, { code: "1264" }, { code: "1262" }];
  assert.equal(defaultTerm(terms, new Date("2026-08-18T12:00:00Z")).code, "1268");
});

test("defaultTerm falls back to the newest term rather than nothing", () => {
  const terms = [{ code: "1264" }, { code: "1262" }];
  assert.equal(defaultTerm(terms, new Date("2026-08-18T12:00:00Z")).code, "1264");
  assert.equal(defaultTerm([], new Date()), null);
  assert.equal(defaultTerm(null, new Date()), null);
});

test("searchAllPages merges the pages it fetched", async () => {
  const calls = capture((n) => ({
    data: { totalItems: 9, totalPages: 3, courses: [{ course: { subject: "CSE", catalogNumber: String(n) }, sections: [] }] },
  }));
  const result = await searchAllPages({ q: "Smith", term: "1268" });
  assert.equal(result.pagesFetched, 3);
  assert.equal(result.pagesFailed, 0);
  assert.equal(result.courses.length, 3);
  assert.deepEqual(calls.map((u) => u.searchParams.get("p")).sort(), ["1", "2", "3"]);
});

test("a result too big for the budget falls back to relevance order", async () => {
  // the first request is always a sorted probe. When totalPages exceeds
  // the budget, that sorted page is the wrong 200 sections, because catalog
  // order front-loads the lowest numbers. So the pull restarts in relevance
  // order and the probe is kept as extra coverage rather than discarded.
  // The cost is one request above the budget, paid only by oversized queries.
  const calls = capture({ data: { totalItems: 100, totalPages: 7, courses: [] } });
  const result = await searchAllPages({ q: "CSE", term: "1268", maxPages: 2 });

  assert.equal(calls.length, 3, "one sorted probe plus maxPages relevance pages");
  assert.equal(result.pagesFetched, 3);
  assert.equal(result.sorted, false, "the caller is told the order is not catalog order");

  const sorted = calls.filter((u) => u.searchParams.has("sort"));
  assert.equal(sorted.length, 1, "only the probe carries sort");
  assert.equal(sorted[0].searchParams.get("p"), "1");
  assert.deepEqual(
    calls.filter((u) => !u.searchParams.has("sort")).map((u) => u.searchParams.get("p")).sort(),
    ["1", "2"],
    "the relevance pull starts again from page 1"
  );
});

test("a result inside the budget stays in catalog order", async () => {
  // The repeatable path: no fallback, every request sorted, no extra probe.
  const calls = capture({ data: { totalItems: 40, totalPages: 3, courses: [] } });
  const result = await searchAllPages({ q: "CSE 2221", term: "1268", maxPages: 5 });

  assert.equal(calls.length, 3);
  assert.equal(result.sorted, true);
  assert.ok(calls.every((u) => u.searchParams.has("sort")), "every page sorted");
});

test("searchAllPages does not fetch again for a single page", async () => {
  const calls = capture({ data: { totalItems: 1, totalPages: 1, courses: [] } });
  const result = await searchAllPages({ q: "CSE 2221", term: "1268" });
  assert.equal(result.pagesFetched, 1);
  assert.equal(calls.length, 1);
});

test("one failing page does not sink the whole search", async () => {
  let n = 0;
  globalThis.fetch = async () => {
    n += 1;
    if (n > 1) throw new TypeError("fetch failed");
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: { totalItems: 4, totalPages: 2, courses: [{ course: {}, sections: [] }] } }),
    };
  };
  const result = await searchAllPages({ q: "Smith", term: "1268" });
  assert.equal(result.courses.length, 1);
  assert.equal(result.pagesFetched, 2);
  assert.equal(result.pagesFailed, 1, "a swallowed page has to be counted, or the page blames the query");
});

test("a GE requirement rides along as gen-categories, spelled exactly", async () => {
  const calls = capture(searchBody);
  await searchClasses({ q: "", term: "1268", genCategory: "GEN Theme: Sustainability" });
  assert.equal(calls[0].searchParams.get("gen-categories"), "GEN Theme: Sustainability");
});

test("no requirement leaves gen-categories off entirely", async () => {
  // Not the same as sending it empty: `gen-categories=` returns zero, so an
  // empty select would silently answer every search with nothing.
  const calls = capture(searchBody);
  await searchClasses({ q: "CSE 2221", term: "1268" });
  assert.ok(!calls[0].searchParams.has("gen-categories"), calls[0].search);

  const blank = capture(searchBody);
  await searchClasses({ q: "", term: "1268", genCategory: "" });
  assert.ok(!blank[0].searchParams.has("gen-categories"), blank[0].search);
});

test("every page of a requirement search carries the requirement", async () => {
  // Including the relevance pull the budget falls back to, which builds its
  // requests from scratch.
  const calls = capture({ data: { totalItems: 900, totalPages: 7, courses: [] } });
  await searchAllPages({ q: "", term: "1268", maxPages: 2, genCategory: "GEN Foundation: Natural Sciences" });
  assert.equal(calls.length, 3);
  assert.ok(
    calls.every((u) => u.searchParams.get("gen-categories") === "GEN Foundation: Natural Sciences"),
    calls.map((u) => u.search).join(" ")
  );
});

test("a requirement survives the retry that drops a wrong subject guess", async () => {
  const calls = capture((n) => ({
    data: n === 1
      ? { totalItems: 0, totalPages: 0, courses: [] }
      : { totalItems: 4, totalPages: 1, courses: [] },
  }));
  await searchAllPages({ q: "Smith 2000", term: "1268", genCategory: "GEN Theme: Sustainability" });
  assert.equal(calls.length, 2);
  assert.ok(calls.some((u) => !u.searchParams.has("subject")), "the subject guess is dropped");
  assert.ok(
    calls.every((u) => u.searchParams.get("gen-categories") === "GEN Theme: Sustainability"),
    calls.map((u) => u.search).join(" ")
  );
});

test("the committed GE categories are unique and verbatim", () => {
  // Upstream matches the string exactly. A trailing space or an "and" for an
  // "&" returns zero rather than an error, so nothing here gets tidied.
  assert.equal(new Set(GEN_CATEGORIES).size, GEN_CATEGORIES.length, "duplicate category");
  for (const name of GEN_CATEGORIES) {
    assert.equal(name, name.trim(), `padded: ${JSON.stringify(name)}`);
  }
});

test("a guessed subject that finds nothing still falls back to free text", async () => {
  const calls = capture({ data: { totalItems: 0, totalPages: 0, courses: [] } });
  await searchAllPages({ q: "Mathur 2153", term: "1268" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].searchParams.get("q"), "Mathur 2153");
  assert.ok(!calls[1].searchParams.has("subject"));
});

// Destructuring drops an unknown parameter without a word, so the scopes are
// pinned at the wire rather than at the call.
test("searchAllPages sends a requirement alongside a subject read off the query", async () => {
  const calls = capture({ data: { totalItems: 2, totalPages: 1, courses: [] } });
  await searchAllPages({ q: "MATH 2153", term: "1268", genCategory: "GEN Theme: Sustainability" });

  assert.equal(calls[0].searchParams.get("subject"), "math");
  assert.equal(calls[0].searchParams.get("q"), "2153", "the subject code moves out of q");
  assert.equal(calls[0].searchParams.get("gen-categories"), "GEN Theme: Sustainability");
});

test("searchAllPages leaves off a scope nobody picked", async () => {
  const calls = capture({ data: { totalItems: 2, totalPages: 1, courses: [] } });
  await searchAllPages({ q: "Smith", term: "1268" });

  assert.equal(calls[0].searchParams.has("subject"), false);
  assert.equal(calls[0].searchParams.has("gen-categories"), false);
});

test("after Autumn finals, the default term is next Spring", () => {
  assert.equal(termCodeFor(new Date(2026, 11, 20, 12)), "1272");
  assert.equal(termCodeFor(new Date(2026, 11, 10, 12)), "1268");
});

test("an answer that stalls after its headers still times out", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  globalThis.fetch = async (_url, { signal }) => ({
    ok: true,
    status: 200,
    json: () => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
  });
  const search = assert.rejects(searchClasses({ q: "CSE 2221", term: "1268" }), /too long to answer/);
  await Promise.resolve();
  await new Promise((resolve) => { setImmediate(resolve); });
  t.mock.timers.tick(60000);
  await search;
});

test("an empty data field is a fault, not a search that found nothing", async () => {
  capture({ data: null });
  await assert.rejects(searchClasses({ q: "CSE 2221", term: "1268" }), ApiError);
});

test("the files a page waits on all give up in the end", async (t) => {
  const { fetch } = globalThis;
  t.after(() => { globalThis.fetch = fetch; });
  const limited = [];
  globalThis.fetch = async (url, init) => { limited.push(Boolean(init?.signal)); throw new Error("offline"); };
  const [courses, headshots, ratings] = await Promise.all(["courses", "headshots", "ratings"].map((name) => import(`../js/${name}.js?limits`)));
  await Promise.allSettled([courses.loadCourses(), headshots.loadHeadshots(), ratings.loadRatingCourses()]);
  assert.deepEqual(limited, [true, true, true]);
});

test("stats is searched for as the subject Ohio State knows", async () => {
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(new URL(url).searchParams.get("q"));
    return { ok: true, status: 200, json: async () => ({ data: { totalItems: 0, totalPages: 1, courses: [] } }) };
  };
  await searchAllPages({ q: "Stats", term: "1272" });
  await searchAllPages({ q: "intro stats", term: "1272" });
  assert.deepEqual(asked, ["STAT", "intro stats"]);
});
