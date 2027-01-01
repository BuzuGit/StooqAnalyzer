import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { toTwelveDataSymbol, twelveDataNotFoundMessage } from '../lib/twelvedata';

// Twelve Data's own 404 text, as the live API returns it (checked 2027-01-01).
const INVALID_SYMBOL =
  '**symbol** or **figi** parameter is missing or invalid. Please provide a valid symbol';
const PLAN_GATE =
  'This symbol is available starting with the Pro or Venture plan. Consider upgrading now';

describe('Twelve Data not-found message', () => {
  it('explains the plan gate for a non-US listing instead of calling it invalid', () => {
    const { symbol, params } = toTwelveDataSymbol('VWRA.L');
    const msg = twelveDataNotFoundMessage('VWRA.L', symbol, params, INVALID_SYMBOL);

    // The whole point: a valid London ticker must not be reported as a typo.
    assert.ok(!msg.includes('invalid'), `should not call it invalid: ${msg}`);
    assert.ok(!msg.includes('figi'), 'Twelve Data internals should not leak to the user');
    assert.match(msg, /London/);
    assert.match(msg, /Pro or Venture plan/);
    assert.match(msg, /Yahoo/);
  });

  it('names whichever exchange was asked for', () => {
    const warsaw = toTwelveDataSymbol('KGH.WA');
    assert.match(
      twelveDataNotFoundMessage('KGH.WA', warsaw.symbol, warsaw.params, INVALID_SYMBOL),
      /Warsaw/
    );
    const xetra = toTwelveDataSymbol('SAP.DE');
    assert.match(
      twelveDataNotFoundMessage('SAP.DE', xetra.symbol, xetra.params, INVALID_SYMBOL),
      /XETRA/
    );
  });

  it('passes Twelve Data’s wording through when no exchange was sent', () => {
    // A bare symbol gets the honest plan message from the API itself, so don't
    // second-guess it.
    const { symbol, params } = toTwelveDataSymbol('VWRA');
    assert.equal(params, '');
    assert.match(twelveDataNotFoundMessage('VWRA', symbol, params, PLAN_GATE), /Pro or Venture/);

    // And a genuine typo stays a typo — we have no grounds to blame the plan.
    const typo = toTwelveDataSymbol('NOTAREALSYM');
    const msg = twelveDataNotFoundMessage('NOTAREALSYM', typo.symbol, typo.params, INVALID_SYMBOL);
    assert.match(msg, /invalid/);
    assert.ok(!msg.includes('Pro or Venture plan'), 'must not invent a plan problem');
  });

  it('treats a US suffix as no exchange, so AAPL.US keeps the API wording', () => {
    const { symbol, params } = toTwelveDataSymbol('AAPL.US');
    assert.equal(symbol, 'AAPL');
    assert.equal(params, '');
    assert.match(
      twelveDataNotFoundMessage('AAPL.US', symbol, params, INVALID_SYMBOL),
      /invalid/
    );
  });

  it('leaves an unrecognised suffix alone rather than guessing an exchange', () => {
    const { symbol, params } = toTwelveDataSymbol('FOO.XYZ');
    assert.equal(symbol, 'FOO.XYZ');
    assert.equal(params, '');
    assert.ok(
      !twelveDataNotFoundMessage('FOO.XYZ', symbol, params, INVALID_SYMBOL).includes('plan')
    );
  });
});
