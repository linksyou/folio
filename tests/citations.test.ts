import assert from "node:assert/strict";
import { test } from "node:test";
import { authorYearList, paperCitations } from "../src/shared/citations.js";

test("a citation is an entire author–year group, never the prose sharing its parentheses", () => {
  for (const entry of [
    "García and Neri, 1983", "López et al., 2002a; Pérez, 1999", "O’Brien & Lee 1968",
    "Müller, Ortiz, and Wu, 2014", "Hsu et\u00a0al. 2009b", "de la Cruz et al., 2020",
  ]) {
    assert(authorYearList(entry), entry);
    const text = "A result (" + entry + ") holds.";
    const [span] = paperCitations(text);
    assert.equal(span?.[0], "(" + entry + ")");
    assert.equal(span?.index, 9);
  }
  for (const other of [
    "2021", "June 2022", "March, 2008", "A Study, 2007", "In 1968", "table 2025",
    "see Stone et al. 2018", "Q=1010", "Lyon et al., 2016 for method details", "Fig. 3; Lim, 2010",
    "e.g., Harris et al., 1904", "Lin et al., 2004; but not Bell, 1998", "number 1 (Lin et al., 2005)",
  ]) assert(!authorYearList(other), other);
  assert.equal(paperCitations("(Zhu et al. 2017) and (Gao, 2021; Tu 1998)").length, 2);
  assert(!authorYearList("Wei, 2009")); // Ambiguous without bibliographic markup.
  assert(authorYearList("Wei, 2009", true));
  assert(!authorYearList("Introduction to Logic, 2008", true));
  assert.deepEqual(paperCitations("(".repeat(12000) + " ").map(x => x[0]), []);
});

test("a confirmed bibliography group supplies context for compact author–year pairs nearby", () => {
  const parts = (s:string) => paperCitations(s).map(m=>m[0]);
  assert.deepEqual(parts("Revised (March, 2019). (Chen, 2021)"), []);
  const text = "Early work (Suh et al., 1989) in spring (Mar., 2001) echoed (Ortiz, 1991), "
    + "(June, 1992), (de Jong, 1993), and (Tran 1997).";
  assert.deepEqual(parts(text), ["(Suh et al., 1989)", "(Ortiz, 1991)", "(de Jong, 1993)"]);
  assert.deepEqual(parts("(van der Meer, 2011) followed by (Lü & Wu, 2020)."),
    ["(van der Meer, 2011)", "(Lü & Wu, 2020)"]);
  assert.deepEqual(parts("(Meeting Room, 2000) results (Su et al., 2019)."), ["(Su et al., 2019)"]);
});
