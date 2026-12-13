import { html, type Raw } from './dom';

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
 * The build date as the Version Check blinks it after the model number, smaller:
 * year, month and day as groups that stay whole (with their dash) when the row wraps.
 */
export function blinkDate(buildDate: string): Raw {
  // a build without release tags has no date to blink: show its commit as text
  if (!/^\d{4}-\d{2}-\d{2}$/.test(buildDate)) return html`<span class="small">commit ${buildDate.replace(/^0\./, '')}</span>`;
  const groups = buildDate.split('-');
  return html`<span class="blink small" role="img" aria-label="build date ${buildDate}">${groups.map((g, i) =>
    html`<span class="blink-group">${i ? html`<span class="blink-sep" aria-hidden="true">-</span>` : ''}${blinkGroup(g)}</span>`)}</span>`;
}
