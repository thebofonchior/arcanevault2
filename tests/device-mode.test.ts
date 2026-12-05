import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DEVICE_MEDIA_QUERIES } from '../src/lib/useDeviceMode';

describe('18. Mobile/Tablet Device Isolation & Desktop Parity', () => {
  it('defines strict width + touch-primary media queries excluding desktop PCs and touch laptops', () => {
    assert.equal(DEVICE_MEDIA_QUERIES.phone, '(max-width: 767.98px)');
    assert.equal(DEVICE_MEDIA_QUERIES.compactViewport, '(max-width: 1023.98px)');
    assert.equal(DEVICE_MEDIA_QUERIES.touchDevice, '(pointer: coarse) and (hover: none)');
    assert.equal(
      DEVICE_MEDIA_QUERIES.mobileOrTablet,
      '(max-width: 1023.98px), (pointer: coarse) and (hover: none)'
    );
    assert.equal(DEVICE_MEDIA_QUERIES.landscape, '(orientation: landscape)');
  });

  it('scopes all responsive/touch helper rules in src/index.css inside @media queries so PC desktop is untouched', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');

    // Tailwind v4 custom variants must align with DEVICE_MEDIA_QUERIES
    assert.match(
      css,
      /@custom-variant\s+mobile-tablet\s*\{\s*@media\s*\(max-width:\s*1023\.98px\),\s*\(pointer:\s*coarse\)\s+and\s+\(hover:\s*none\)/
    );
    assert.match(css, /@custom-variant\s+phone\s*\{\s*@media\s*\(max-width:\s*767\.98px\)/);
    assert.match(
      css,
      /@custom-variant\s+touch-device\s*\{\s*@media\s*\(pointer:\s*coarse\)\s+and\s+\(hover:\s*none\)/
    );

    // Every .av-safe-*, .av-modal-*, .av-scroll-tabs, .av-stepper-btn, .av-untrap-scroll,
    // .av-sticky-col, .av-touch-reveal selector must appear AFTER the mobile/tablet @media block opens.
    const mediaStart = css.indexOf('@media (max-width: 1023.98px), (pointer: coarse) and (hover: none)');
    assert.ok(mediaStart > 0, 'Expected mobile/tablet @media block in src/index.css');

    const beforeMedia = css.slice(0, mediaStart);
    const forbiddenOutsideMedia = [
      '.av-safe-top',
      '.av-safe-bottom',
      '.av-safe-x',
      '.av-safe-all',
      '.av-modal-backdrop',
      '.av-modal-panel',
      '.av-modal-shell',
      '.av-modal-close',
      '.av-modal-footer',
      '.av-scroll-tabs',
      '.av-touch-btn',
      '.av-stepper-btn',
      '.av-hit-expand',
      '.av-untrap-scroll',
      '.av-table-scroll',
      '.av-sticky-col',
      '.av-touch-reveal',
    ];
    for (const selector of forbiddenOutsideMedia) {
      assert.equal(
        beforeMedia.includes(selector),
        false,
        `Selector ${selector} must not be declared outside mobile/tablet @media queries`
      );
    }
  });
});
