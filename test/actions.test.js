import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateActions, ACTION_TYPES, KEY_NAMES } from '../src/actions.js';
import { CONFIG } from '../src/config.js';

describe('validateActions — shape', () => {
  it('accepts an empty list', () => {
    assert.deepEqual(validateActions([]), []);
  });

  it('rejects a non-array', () => {
    assert.throws(() => validateActions('click'), /must be an array/);
    assert.throws(() => validateActions({ type: 'click' }), /must be an array/);
  });

  it('rejects more than MAX_ACTIONS steps', () => {
    const many = Array.from({ length: CONFIG.MAX_ACTIONS + 1 }, () => ({ type: 'wait', ms: 1 }));
    assert.throws(() => validateActions(many), /Too many actions/);
  });

  it('rejects entries that are not objects', () => {
    assert.throws(() => validateActions(['click']), /Action 1: must be an object/);
    assert.throws(() => validateActions([null]), /Action 1: must be an object/);
  });

  it('rejects unknown action types, including anything that smells like code', () => {
    for (const type of ['evaluate', 'eval', 'script', 'javascript', 'goto', undefined]) {
      assert.throws(() => validateActions([{ type }]), /unknown type/);
    }
  });

  it('rejects fields an action type does not take', () => {
    assert.throws(() => validateActions([{ type: 'click', selector: 'a', javascript: 'alert(1)' }]), /unexpected field "javascript"/);
    assert.throws(() => validateActions([{ type: 'wait', ms: 5, selector: 'a' }]), /unexpected field "selector"/);
    assert.throws(() => validateActions([{ type: 'reload', selector: 'a' }]), /unexpected field/);
  });

  it('ignores undefined fields (schema layers may add them)', () => {
    assert.deepEqual(validateActions([{ type: 'wait', ms: 5, selector: undefined }]), [{ type: 'wait', ms: 5 }]);
  });

  it('names the failing step by position', () => {
    assert.throws(() => validateActions([{ type: 'wait', ms: 1 }, { type: 'press', key: 'F13' }]), /^Error: Action 2 \(press\)/);
  });

  it('exposes every documented type', () => {
    assert.deepEqual(ACTION_TYPES, ['click', 'hover', 'fill', 'press', 'scrollTo', 'wait', 'waitForSelector', 'clearStorage', 'reload']);
  });
});

describe('validateActions — targets', () => {
  it('click needs a selector or text', () => {
    assert.throws(() => validateActions([{ type: 'click' }]), /needs a selector, text, or both/);
  });

  it('text alone searches clickable elements; timeout gets its default', () => {
    const [a] = validateActions([{ type: 'click', text: 'Start Game' }]);
    assert.match(a.selector, /button/);
    assert.equal(a.text, 'Start Game');
    assert.equal(a.timeout, CONFIG.SELECTOR_TIMEOUT_DEFAULT);
  });

  it('keeps a given selector and timeout', () => {
    const [a] = validateActions([{ type: 'hover', selector: '.menu > li', timeout: 100 }]);
    assert.equal(a.selector, '.menu > li');
    assert.equal(a.timeout, 100);
  });

  it('rejects empty, oversized and non-string selectors', () => {
    assert.throws(() => validateActions([{ type: 'click', selector: '  ' }]), /non-empty string/);
    assert.throws(() => validateActions([{ type: 'click', selector: 42 }]), /non-empty string/);
    assert.throws(() => validateActions([{ type: 'click', selector: 'a'.repeat(CONFIG.SELECTOR_MAX_LENGTH + 1) }]), /selector too long/);
  });

  it('rejects Puppeteer selector extensions — plain CSS only', () => {
    for (const selector of ['::-p-xpath(//a)', 'div ::-p-text(hi)', 'xpath///a', 'pierce/a', 'text/Start', 'aria/Start', 'a >>> b',
      'xpath=//a', 'pierce=a', 'text=Start', 'aria=Start', ' XPath = //a']) {
      assert.throws(() => validateActions([{ type: 'click', selector }]), /only plain CSS selectors/, selector);
    }
  });

  it('rejects empty or oversized text', () => {
    assert.throws(() => validateActions([{ type: 'click', text: '' }]), /text must be a non-empty string/);
    assert.throws(() => validateActions([{ type: 'click', text: 'x'.repeat(CONFIG.ACTION_TEXT_MAX_LENGTH + 1) }]), /text too long/);
  });

  it('bounds timeout', () => {
    assert.throws(() => validateActions([{ type: 'click', selector: 'a', timeout: CONFIG.SELECTOR_TIMEOUT_MAX + 1 }]), /timeout must be an integer/);
    assert.throws(() => validateActions([{ type: 'click', selector: 'a', timeout: -1 }]), /timeout must be an integer/);
    assert.throws(() => validateActions([{ type: 'click', selector: 'a', timeout: '5' }]), /timeout must be an integer/);
  });
});

describe('validateActions — fill, press, wait, waitForSelector', () => {
  it('fill needs a selector and a string value', () => {
    assert.throws(() => validateActions([{ type: 'fill', value: 'x' }]), /selector must be a non-empty string/);
    assert.throws(() => validateActions([{ type: 'fill', selector: '#q' }]), /value must be a string/);
    assert.throws(() => validateActions([{ type: 'fill', selector: '#q', value: 3 }]), /value must be a string/);
    assert.throws(() => validateActions([{ type: 'fill', selector: '#q', value: 'x'.repeat(CONFIG.ACTION_VALUE_MAX_LENGTH + 1) }]), /value too long/);
  });

  it('fill accepts an empty value (clears the field)', () => {
    assert.equal(validateActions([{ type: 'fill', selector: '#q', value: '' }])[0].value, '');
  });

  it('press accepts named keys and single printable characters only', () => {
    for (const key of [...KEY_NAMES, 'a', 'Z', '7', '/']) {
      assert.doesNotThrow(() => validateActions([{ type: 'press', key }]), key);
    }
    for (const key of ['F13', 'Control+A', 'ab', '', ' ', '\n', 'é', 5, undefined]) {
      assert.throws(() => validateActions([{ type: 'press', key }]), /key must be/, String(key));
    }
  });

  it('wait is bounded', () => {
    assert.doesNotThrow(() => validateActions([{ type: 'wait', ms: 0 }]));
    assert.doesNotThrow(() => validateActions([{ type: 'wait', ms: CONFIG.ACTION_WAIT_MAX }]));
    assert.throws(() => validateActions([{ type: 'wait', ms: CONFIG.ACTION_WAIT_MAX + 1 }]), /ms must be an integer/);
    assert.throws(() => validateActions([{ type: 'wait' }]), /ms must be an integer/);
    assert.throws(() => validateActions([{ type: 'wait', ms: 1.5 }]), /ms must be an integer/);
  });

  it('waitForSelector: hidden must be boolean and cannot combine with text', () => {
    assert.doesNotThrow(() => validateActions([{ type: 'waitForSelector', selector: '.spinner', hidden: true }]));
    assert.throws(() => validateActions([{ type: 'waitForSelector', selector: '.x', hidden: 'yes' }]), /hidden must be true or false/);
    assert.throws(() => validateActions([{ type: 'waitForSelector', text: 'Done', hidden: true }]), /hidden cannot be combined with text/);
  });

  it('clearStorage and reload take no fields', () => {
    assert.deepEqual(validateActions([{ type: 'clearStorage' }, { type: 'reload' }]), [{ type: 'clearStorage' }, { type: 'reload' }]);
  });

  it('error messages carry no file paths', () => {
    try {
      validateActions([{ type: 'click', selector: '::-p-xpath(//a)' }]);
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(!err.message.includes('/Users') && !err.message.includes('node_modules'));
    }
  });
});
