import { html, type Raw } from './dom';
import { isDateBuild } from '../lib/version';

/**
 * The model number as Anduril's Version Check blinks it: each digit as that many
 * flashes, 0 as one short flash, hex letters a-f as 10-15 flashes.
 */
export function blinkCounts(modelNumber: string): number[] {
  return [...modelNumber.toLowerCase()].map((ch) => {
    if (ch >= '0' && ch <= '9') return Number(ch);
    const i = 'abcdef'.indexOf(ch);
    return i >= 0 ? 10 + i : 0;
  });
}

/**
 * One digit over its flashes: dots in rows of five (countable like tally marks),
 * 0 as a short bar (the quick flash). Every digit cell has the same width.
 */
function blinkDigit(ch: string, count: number): Raw {
  return html`<span class="blink-digit"><span class="blink-char">${ch}</span><span class="blink-dots" aria-hidden="true">${
    count === 0 ? html`<i class="dot zero"></i>` : Array.from({ length: count }, () => html`<i class="dot"></i>`)
  }</span></span>`;
}

function blinkGroup(digits: string): Raw {
  const counts = blinkCounts(digits);
  return html`${[...digits].map((d, i) => blinkDigit(d, counts[i]))}`;
}

export function blinkReadout(modelNumber: string): Raw {
  return html`<span class="blink" role="img" aria-label="Version Check blinks for ${modelNumber}">${blinkGroup(modelNumber)}</span>`;
}

/**
 * The build as the Version Check blinks it after the model number, smaller. A date: year, month
 * and day as groups that stay whole (with their dash) when the row wraps. A build without release
 * tags (`0.<hash>`, add-commit-version-string D6): `0`, then the hash, whose digits blink as dots
 * and whose letters a-f buzz; each buzz is a zigzag in the dots' colour and a digit's cell width.
 */
export function blinkBuild(build: string): Raw {
  if (isDateBuild(build)) {
    return html`<span class="blink small" role="img" aria-label="build date ${build}">${build.split('-').map((g, i) =>
      html`<span class="blink-group">${i ? sep : ''}${blinkGroup(g)}</span>`)}</span>`;
  }
  const commit = /^0\.([0-9a-f]+)$/.exec(build)?.[1];
  if (!commit) return html`<span class="small">${build}</span>`;
  return html`<span class="blink small" role="img" aria-label="build commit ${commit}"><span class="blink-group">${blinkGroup('0')}</span><span class="blink-group hash">${sep}${
    [...commit].map((ch) => (ch >= '0' && ch <= '9' ? blinkDigit(ch, Number(ch)) : buzzCell(ch)))}</span></span>`;
}

const sep = html`<span class="blink-sep" aria-hidden="true">-</span>`;

/** A letter of a commit: the light buzzes it instead of counting it out. */
function buzzCell(ch: string): Raw {
  return html`<span class="blink-digit"><span class="blink-char">${ch}</span><span class="blink-dots" aria-hidden="true"><svg class="buzz" viewBox="0 0 20 6" preserveAspectRatio="none"><polyline points="0,5 2.5,1 5,5 7.5,1 10,5 12.5,1 15,5 17.5,1 20,5"/></svg></span></span>`;
}
