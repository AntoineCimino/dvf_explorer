/** Which yearly files the page needs now. Each year weighs about 4 MB, so they are not all read on arrival. */
export type YearNeeds = {
  years: string[]; // Published years, newest first.
  year: string; // Displayed year, or "all".
  indicators: boolean; // The "Indicateurs" tab is shown: the only one that reads the indicators.
  hasPlace: boolean; // The trend of a place covers every year.
  everyPlace: boolean; // The recent years were not enough to find a place.
};

export const RECENT_YEARS = 2;

export function neededYears({ years, year, indicators, hasPlace, everyPlace }: YearNeeds): { kpis: string[]; places: string[] } {
  return {
    // The sales and the first screen show no indicator; a place shows its trend over every year.
    kpis: indicators ? years.filter((item) => hasPlace || year === "all" || item === year) : [],
    // The recent lists name almost every place. Every year shown together is not a reason to read the older ones.
    places: years.filter((item, index) => everyPlace || index < RECENT_YEARS || item === year),
  };
}

/** Some 2014 and 2015 rows have no commune name: such a place cannot be searched, only its code is known. */
export function namedPlaces<T extends { label?: string | null }>(places: T[] | undefined): T[] {
  return (places ?? []).filter((item) => item.label);
}

export function namedCommunes<T extends { commune?: string | null; insee_code: string }>(rows: T[] | undefined): T[] {
  return (rows ?? []).map((item) => item.commune ? item : { ...item, commune: `Commune ${item.insee_code}` });
}
