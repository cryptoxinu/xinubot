/** What the numbers of the World Meteorological Organization mean, as the service lists them. */
interface Sky {
  words: string;
  emoji: string;
  /** What falls. */
  falls?: 'rain' | 'snow';
}
const of = (words: string, emoji: string, falls?: Sky['falls']): Sky => ({
  ...{ words, emoji },
  ...(falls === undefined ? {} : { falls }),
});
const SKIES: Readonly<Record<number, Sky>> = {
  0: of('Clear', '☀️'),
  1: of('Mostly clear', '🌤️'),
  2: of('Partly cloudy', '⛅'),
  3: of('Cloudy', '☁️'),
  45: of('Fog', '🌫️'),
  48: of('Freezing fog', '🌫️'),
  51: of('Light drizzle', '🌦️', 'rain'),
  53: of('Drizzle', '🌦️', 'rain'),
  55: of('Heavy drizzle', '🌧️', 'rain'),
  56: of('Light freezing drizzle', '🌧️', 'rain'),
  57: of('Freezing drizzle', '🌧️', 'rain'),
  61: of('Light rain', '🌦️', 'rain'),
  63: of('Rain', '🌧️', 'rain'),
  65: of('Heavy rain', '🌧️', 'rain'),
  66: of('Light freezing rain', '🌧️', 'rain'),
  67: of('Freezing rain', '🌧️', 'rain'),
  71: of('Light snow', '🌨️', 'snow'),
  73: of('Snow', '🌨️', 'snow'),
  75: of('Heavy snow', '❄️', 'snow'),
  77: of('Snow grains', '🌨️', 'snow'),
  80: of('Light showers', '🌦️', 'rain'),
  81: of('Showers', '🌧️', 'rain'),
  82: of('Violent showers', '⛈️', 'rain'),
  85: of('Light snow showers', '🌨️', 'snow'),
  86: of('Heavy snow showers', '❄️', 'snow'),
  95: of('Thunderstorm', '⛈️', 'rain'),
  96: of('Thunderstorm with hail', '⛈️', 'rain'),
  97: of('Heavy thunderstorm', '⛈️', 'rain'),
  99: of('Thunderstorm with heavy hail', '⛈️', 'rain'),
};
const UNKNOWN = of('Not known', '❔');

export const skyOf = (code: number): Sky => SKIES[code] ?? UNKNOWN;
