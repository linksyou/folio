/** A whole parenthesized author–year list can be carried verbatim. A lone
 * name and year is ambiguous (dates, product names) without a reference
 * anchor or a second citation. Never swallow a sentence inside parentheses. */
export function authorYearList(value: string, linked = false): boolean {
  if (!/[12]\d{3}/u.test(value)) return false;
  const entries = value.trim().replace(/\s+/gu, " ").split(/ ?; ?/u);
  return entries.every(entry => {
    const year = /[12]\d{3}[a-z]?$/u.exec(entry);
    if (!year || entry.charAt(year.index - 1) !== " ") return false;
    const authors = entry.slice(0, year.index).trimEnd().replace(/,$/u, "");
    const names = authors.replace(/ et al\.$/u, "").split(/, | (?:and|&) /u);
    if (!linked && entries.length === 1 && names.length === 1 && authors === names[0]) return false;
    return names.every((name, i) => {
      const last = i === names.length - 1 && i > 0 ? name.replace(/^(?:and|&) /u, "") : name;
      return /^(?:(?:da|de|del|der|di|la|van|von) )*\p{Lu}[\p{L}\p{M}'’.-]*$/u.test(last);
    });
  });
}

// A publication date can also look like a surname followed by a comma.
const month = /^(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?,/iu;

export function paperCitations(text: string) {
  if (!text.includes("(")) return [];
  const groups: RegExpExecArray[] = [];
  let confirmed = false;
  for (const span of text.matchAll(/\(([^()]+)\)/gu)) {
    const entry = span[1].trim();
    if (authorYearList(entry)) confirmed = true;
    else if (!/,\s+[12]\d{3}[a-z]?$/u.test(entry) || month.test(entry) || !authorYearList(entry, true)) continue;
    groups.push(span);
  }
  // Never infer a bibliography from isolated "(Name, year)" strings.
  return confirmed ? groups : [];
}
