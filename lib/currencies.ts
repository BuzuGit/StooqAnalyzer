/**
 * Currency codes quoted in NBP table A (average mid rates against PLN, daily), plus
 * XAU — not a table A currency but NBP's separate gold fixing, which behaves like one.
 * Shared by the NBP source (to reject a typo before firing ~25 requests) and the PLN
 * conversion (to know which currencies NBP can convert and which need Yahoo).
 */
export const NBP_SERIES_CODES: ReadonlySet<string> = new Set([
  'THB', 'USD', 'AUD', 'HKD', 'CAD', 'NZD', 'SGD', 'EUR', 'HUF', 'CHF', 'GBP',
  'UAH', 'JPY', 'CZK', 'DKK', 'ISK', 'NOK', 'SEK', 'RON', 'TRY', 'ILS', 'CLP',
  'PHP', 'MXN', 'ZAR', 'BRL', 'MYR', 'IDR', 'INR', 'KRW', 'CNY', 'XDR', 'XAU',
]);
