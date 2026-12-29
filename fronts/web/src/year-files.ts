/** The published figures, as the page reads them. */

/** Some 2014 and 2015 rows have no commune name: only its code is known. */
export function namedCommunes<T extends { commune?: string | null; insee_code: string }>(rows: T[] | undefined): T[] {
  return (rows ?? []).map((item) => item.commune ? item : { ...item, commune: `Commune ${item.insee_code}` });
}
