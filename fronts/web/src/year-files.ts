/** Which yearly files the page needs now. Each year weighs about 4 MB, so they are not all read on arrival. */
export type YearNeeds = {
  years: string[]; // Published years, newest first.
  year: string; // Displayed year, or "all".
  hasPlace: boolean; // The trend of a place is shown: it covers every year.
  everyPlace: boolean; // The recent years were not enough to find a place.
};

export const RECENT_YEARS = 2;

export function neededYears({ years, year, hasPlace, everyPlace }: YearNeeds): { kpis: string[]; places: string[] } {
  const shown = (item: string) => year === "all" || item === year;
  return {
    // A place shows its trend over every year.
    kpis: years.filter((item) => hasPlace || shown(item)),
    places: years.filter((item, index) => everyPlace || index < RECENT_YEARS || shown(item)),
  };
}

/** Some 2014 and 2015 rows have no commune name: such a place cannot be searched, only its code is known. */
export function namedPlaces<T extends { label?: string | null }>(places: T[] | undefined): T[] {
  return (places ?? []).filter((item) => item.label);
}

export function namedCommunes<T extends { commune?: string | null; insee_code: string }>(rows: T[] | undefined): T[] {
  return (rows ?? []).map((item) => item.commune ? item : { ...item, commune: `Commune ${item.insee_code}` });
}
