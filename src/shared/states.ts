import { TOP_CITIES_BY_STATE } from './topCities';
import type { CityLocation, StateMeta, USRegion } from './types';
import { toNullProto } from './units';

// References top-10 city names from topCities.ts to avoid coordinate drift; tuples define non-top-10 weather stations
type CitySpec = string | readonly [name: string, lat: number, lon: number];
type StateRow = readonly [
  code: string,
  fips: string,
  name: string,
  region: USRegion,
  cities: readonly CitySpec[],
  labelOffset?: readonly [number, number],
];

const STATE_ROWS: readonly StateRow[] = [
  ["AL", "01", "Alabama", "Southeast", ["Birmingham","Montgomery","Mobile","Huntsville"]],
  ["AK", "02", "Alaska", "Pacific", ["Anchorage","Fairbanks","Juneau",["Utqiagvik",71.29,-156.79]]],
  ["AZ", "04", "Arizona", "Southwest", ["Phoenix","Tucson",["Flagstaff",35.2,-111.65],["Yuma",32.69,-114.63]]],
  ["AR", "05", "Arkansas", "Southeast", ["Little Rock","Fayetteville","Fort Smith"]],
  ["CA", "06", "California", "West", ["Los Angeles","San Francisco","Sacramento","San Diego"]],
  ["CO", "08", "Colorado", "West", ["Denver","Colorado Springs",["Grand Junction",39.06,-108.55],["Aspen",39.19,-106.82]]],
  ["CT", "09", "Connecticut", "Northeast", ["Hartford","New Haven","Bridgeport"], [22,16]],
  ["DE", "10", "Delaware", "Northeast", ["Wilmington","Dover",["Rehoboth Beach",38.72,-75.08]], [34,8]],
  ["FL", "12", "Florida", "Southeast", ["Miami","Orlando","Tampa","Jacksonville"]],
  ["GA", "13", "Georgia", "Southeast", ["Atlanta","Savannah","Augusta"]],
  ["HI", "15", "Hawaii", "Pacific", ["Honolulu","Hilo","Kahului",["Lihue",21.98,-159.37]]],
  ["ID", "16", "Idaho", "West", ["Boise","Idaho Falls","Coeur d'Alene"]],
  ["IL", "17", "Illinois", "Midwest", ["Chicago","Springfield","Peoria"]],
  ["IN", "18", "Indiana", "Midwest", ["Indianapolis","Fort Wayne","Evansville"]],
  ["IA", "19", "Iowa", "Midwest", ["Des Moines","Cedar Rapids","Sioux City"]],
  ["KS", "20", "Kansas", "Midwest", ["Wichita","Topeka",["Dodge City",37.75,-100.02]]],
  ["KY", "21", "Kentucky", "Southeast", ["Louisville","Lexington","Bowling Green"]],
  ["LA", "22", "Louisiana", "Southeast", ["New Orleans","Baton Rouge","Shreveport"]],
  ["ME", "23", "Maine", "Northeast", ["Portland","Bangor",["Caribou",46.86,-68.01]]],
  ["MD", "24", "Maryland", "Northeast", ["Baltimore",["Annapolis",38.98,-76.49],["Ocean City",38.34,-75.08]], [26,24]],
  ["MA", "25", "Massachusetts", "Northeast", ["Boston","Worcester","Springfield"], [34,-8]],
  ["MI", "26", "Michigan", "Midwest", ["Detroit","Grand Rapids",["Marquette",46.54,-87.4]]],
  ["MN", "27", "Minnesota", "Midwest", ["Minneapolis","Duluth","Rochester"]],
  ["MS", "28", "Mississippi", "Southeast", ["Jackson","Biloxi","Tupelo"]],
  ["MO", "29", "Missouri", "Midwest", ["Kansas City","St. Louis","Springfield"]],
  ["MT", "30", "Montana", "West", ["Billings","Missoula","Great Falls"]],
  ["NE", "31", "Nebraska", "Midwest", ["Omaha","Lincoln","North Platte"]],
  ["NV", "32", "Nevada", "West", ["Las Vegas","Reno",["Elko",40.83,-115.76]]],
  ["NH", "33", "New Hampshire", "Northeast", ["Concord","Manchester",["Mount Washington",44.27,-71.3]], [22,-24]],
  ["NJ", "34", "New Jersey", "Northeast", ["Newark","Trenton",["Atlantic City",39.36,-74.42]], [26,2]],
  ["NM", "35", "New Mexico", "Southwest", ["Albuquerque","Santa Fe","Las Cruces"]],
  ["NY", "36", "New York", "Northeast", ["New York","Buffalo","Albany","Syracuse"]],
  ["NC", "37", "North Carolina", "Southeast", ["Charlotte","Raleigh",["Asheville",35.6,-82.55],"Wilmington"]],
  ["ND", "38", "North Dakota", "Midwest", ["Fargo","Bismarck","Minot"]],
  ["OH", "39", "Ohio", "Midwest", ["Columbus","Cleveland","Cincinnati"]],
  ["OK", "40", "Oklahoma", "Southwest", ["Oklahoma City","Tulsa","Lawton"]],
  ["OR", "41", "Oregon", "West", ["Portland","Eugene","Bend"]],
  ["PA", "42", "Pennsylvania", "Northeast", ["Philadelphia","Pittsburgh","Harrisburg"]],
  ["RI", "44", "Rhode Island", "Northeast", ["Providence","Newport"], [42,4]],
  ["SC", "45", "South Carolina", "Southeast", ["Charleston","Columbia","Greenville"]],
  ["SD", "46", "South Dakota", "Midwest", ["Sioux Falls","Rapid City","Pierre"]],
  ["TN", "47", "Tennessee", "Southeast", ["Nashville","Memphis","Knoxville"]],
  ["TX", "48", "Texas", "Southwest", ["Austin","Houston","Dallas","El Paso"]],
  ["UT", "49", "Utah", "West", ["Salt Lake City","St. George",["Moab",38.57,-109.55]]],
  ["VT", "50", "Vermont", "Northeast", ["Burlington","Montpelier","Rutland"], [-12,-26]],
  ["VA", "51", "Virginia", "Southeast", ["Richmond","Virginia Beach","Roanoke"]],
  ["WA", "53", "Washington", "West", ["Seattle","Spokane",["Yakima",46.6,-120.51]]],
  ["WV", "54", "West Virginia", "Southeast", ["Charleston","Morgantown","Huntington"]],
  ["WI", "55", "Wisconsin", "Midwest", ["Milwaukee","Madison","Green Bay"]],
  ["WY", "56", "Wyoming", "West", ["Cheyenne","Casper","Jackson"]],
];

function resolveStateCitySpec(code: string, spec: CitySpec): CityLocation {
  if (typeof spec !== 'string') {
    return { name: spec[0], lat: spec[1], lon: spec[2] };
  }
  const match = TOP_CITIES_BY_STATE[code]?.find((c) => c.name === spec);
  if (!match) {
    throw new Error(`Missing top city "${spec}" in TOP_CITIES_BY_STATE.${code}`);
  }
  return { name: match.name, lat: match.lat, lon: match.lon };
}

export const US_STATES: StateMeta[] = STATE_ROWS.map(
  ([code, fips, name, region, rawCities, labelOffset]) => {
    const cities = rawCities.map((spec) => resolveStateCitySpec(code, spec));
    const primary = cities[0]!;
    return {
      code,
      fips,
      name,
      region,
      lat: primary.lat,
      lon: primary.lon,
      primaryCity: primary.name,
      cities,
      ...(labelOffset ? { labelOffset: [labelOffset[0], labelOffset[1]] as [number, number] } : {}),
    };
  },
);

export const US_REGIONS: readonly USRegion[] = [
  'Northeast',
  'Southeast',
  'Midwest',
  'Southwest',
  'West',
  'Pacific',
];

export const REGION_STATE_CODES: Record<USRegion, string[]> = US_REGIONS.reduce(
  (acc, region) => {
    acc[region] = US_STATES.filter((s) => s.region === region).map((s) => s.code);
    return acc;
  },
  {} as Record<USRegion, string[]>,
);

export const STATE_BY_CODE: Record<string, StateMeta> = toNullProto(
  Object.fromEntries(US_STATES.map((s) => [s.code, s])),
);

export const STATE_BY_FIPS: Record<string, StateMeta> = toNullProto(
  Object.fromEntries(US_STATES.map((s) => [s.fips, s])),
);

export function findStateCity(code: string, cityName?: string | null): CityLocation | null {
  const meta = STATE_BY_CODE[code];
  if (!meta) return null;
  if (!cityName) return meta.cities[0] ?? null;
  const lower = cityName.trim().toLowerCase();
  return (
    TOP_CITIES_BY_STATE[code]?.find((c) => c.name.toLowerCase() === lower) ??
    meta.cities.find((c) => c.name.toLowerCase() === lower) ??
    null
  );
}
