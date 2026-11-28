import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { viewFromQuery, viewToQuery, ViewState } from '../lib/viewState';

describe('shareable view links', () => {
  it('round-trip every setting, including the PLN view and the change view', () => {
    const view: ViewState = {
      tickers: ['WSE:WIG20', 'KGH.WA'],
      source: 'google',
      from: '2020-01-02',
      to: '2024-12-31',
      view: 'change',
      log: true,
      basis: 'adjClose',
      focus: 'KGH.WA',
      currency: 'PLN',
      fx: 'yahoo',
      real: true,
    };
    const query = viewToQuery(view);
    assert.ok(query.startsWith('tickers=WSE:WIG20,KGH.WA&source=google'), 'commas and colons stay readable');
    assert.deepEqual(viewFromQuery(query), view);
  });

  it('keeps a ticker’s own source in the link, readable', () => {
    const view: ViewState = { tickers: ['SPY', 'fred:DGS10', 'google:WSE:WIG20'], source: 'yahoo', focus: 'fred:DGS10' };
    const query = viewToQuery(view);
    assert.equal(query, 'tickers=SPY,fred:DGS10,google:WSE:WIG20&source=yahoo&focus=fred:DGS10');
    assert.deepEqual(viewFromQuery(query)?.tickers, view.tickers);
  });

  it('leaves defaults out of the link', () => {
    assert.equal(
      viewToQuery({ tickers: ['AAPL'], source: 'yahoo', view: 'price', fx: 'nbp' }),
      'tickers=AAPL&source=yahoo'
    );
  });

  it('drops anything it doesn’t recognise instead of trusting the address bar', () => {
    const view = viewFromQuery('tickers=AAPL&source=nasdaq&view=bogus&from=yesterday&ccy=EUR&fx=ecb&real=yes');
    assert.deepEqual(view, {
      tickers: ['AAPL'],
      source: 'yahoo',
      from: undefined,
      to: undefined,
      view: undefined,
      log: false,
      basis: undefined,
      focus: undefined,
      currency: undefined,
      fx: undefined,
      real: undefined,
    });
    assert.equal(viewFromQuery('source=yahoo'), null, 'no tickers, no view');
  });
});
