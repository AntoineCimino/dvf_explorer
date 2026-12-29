/** Finding a place of the published lists from what a visitor types. */
import { plainText } from "./filters.ts";
import type { Place } from "./published.ts";

/** A commune of the published list: its cadastral sections are given by postcode, "" when none is known. */
export type ListedCommune = { insee_code: string; label: string; department: string; code_postal: string; sections: Record<string, string[]> };

/** The places a visitor can search: the communes, then their sections, both in the order of the names. */
export function listPlaces(communes: ListedCommune[]): Place[] {
  const all = communes.map(({ insee_code, label, department, code_postal }): Place => ({ label, kind: "commune", insee_code, department, code_postal }));
  for (const { insee_code, label, department, sections } of communes) {
    const named = Object.entries(sections).flatMap(([code_postal, names]) => names.map((section) => ({ section, code_postal })));
    named.sort((left, right) => left.section < right.section ? -1 : 1);
    for (const { section, code_postal } of named) all.push({ label: `${label} · section ${section}`, kind: "section", insee_code, department, code_postal, section });
  }
  return all;
}

/** "7", "07", "7e", "7ème", "1er": the number of an arrondissement. */
const NUMBER = /^0*(\d{1,2})(?:ER|ERE|E|EME)?$/;
const pattern = (words: string[]) => new RegExp(words.join("[^A-Z0-9]+"));
/** Some postcodes are published without their leading zero ("6000" for Nice). */
const fullCode = (item: Place) => { const code = item.code_postal ?? ""; return code.length === 4 ? `0${code}` : code; };

/**
 * The places a text names, best first. Pressing Enter opens the first one, so a doubtful match must not come first.
 * - "saint étienne" finds "SAINT-ETIENNE": the published names have no accent, and hyphens or apostrophes vary.
 * - "Paris 7", "Paris 7e" or "Lyon 6ème" find the arrondissement, published as "PARIS 07" and "LYON 6EME".
 * - "33000" finds the places of that postcode.
 * - "Guéret 23000", "23000 Guéret" or "Saint-Denis 93" find the place of that name with that postcode, or with a
 *   postcode starting that way: the list does not empty while the postcode is being typed.
 * A commune is published with one postcode only, its sections with their own: "33800" and "Bordeaux 33800" are
 * Bordeaux, through its sections, and Bordeaux comes before them.
 */
export function matchPlaces(places: Place[], text: string, limit = 8): Place[] {
  const words = plainText(text).split(" ").filter((word) => word && word !== "SECTION");
  if (!words.length) return [];
  const term = words.join(" ");
  const written = pattern(words);
  const digits = /^\d+$/.test(term);
  const numbered = words.some((word) => NUMBER.test(word)) && words.some((word) => /[A-Z]/.test(word) && !NUMBER.test(word))
    ? pattern(words.map((word) => NUMBER.test(word) ? `0*${Number(NUMBER.exec(word)![1])}(?!\\d)` : word))
    : null;
  // A postcode after the name, or a whole postcode before it.
  const last = words[words.length - 1];
  const codeLast = words.length > 1 && /^\d{1,5}$/.test(last);
  const codeFirst = !codeLast && words.length > 1 && /^\d{5}$/.test(words[0]);
  const names = codeLast ? words.slice(0, -1) : codeFirst ? words.slice(1) : [];
  const code = names.some((word) => /[A-Z]/.test(word)) ? (codeLast ? last : words[0]) : "";
  const nameTerm = names.join(" ");
  const named = code ? pattern(names) : null;
  // The exact name first, then names starting with it: "Bordeaux" is not "Artigues-près-Bordeaux". Sections come last.
  const rank = (item: Place, wanted: string) => {
    if (item.kind === "section") return 3;
    const name = plainText(item.label);
    return name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2;
  };
  // Every pattern holds the words of the name as they are written: most places are left out by their first one.
  const anchor = words.find((word) => /[A-Z]/.test(word) && !NUMBER.test(word));
  const found: Array<[number, Place]> = []; // The text is a name, or a postcode.
  const coded: Array<[number, Place]> = []; // The text is a name with a postcode.
  const otherCode: Place[] = []; // Communes published with another postcode.
  const withSection = new Set<string>(); // Communes with a section in that postcode.
  const communes = new Set<string>(); // Communes already found: one is sometimes listed twice.
  for (const item of places) {
    if (anchor && !item.label.includes(anchor)) continue;
    if (numbered?.test(item.label)) found.push([item.kind === "section" ? 3 : plainText(item.label).startsWith(words[0]) ? 0 : 2, item]);
    else if (written.test(item.label)) found.push([rank(item, term), item]);
    else if (digits || named?.test(item.label)) {
      if (digits ? fullCode(item).includes(term) : fullCode(item).startsWith(code)) {
        (digits ? found : coded).push([digits ? (item.kind === "section" ? 3 : 2) : rank(item, nameTerm), item]);
        (item.kind === "section" ? withSection : communes).add(item.insee_code);
      } else if (item.kind === "commune") otherCode.push(item);
    }
  }
  for (const item of otherCode) {
    if (!withSection.has(item.insee_code) || communes.has(item.insee_code)) continue;
    communes.add(item.insee_code);
    (digits ? found : coded).push([digits ? 2 : rank(item, nameTerm), item]);
  }
  // "Paris 7" is the 7th arrondissement: its number is not also read as the start of a postcode, which every
  // arrondissement of Paris shares.
  const arrondissement = code.length <= 2 && found.some(([, item]) => item.kind === "commune");
  return (arrondissement ? found : [...found, ...coded]).sort((left, right) => left[0] - right[0]).slice(0, limit).map(([, item]) => item);
}
