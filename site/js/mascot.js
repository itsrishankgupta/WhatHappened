// the question mark. only the eyes change
const INK = '#0e0e0e'
const BODY = `<path d="M102 172 C98 96 224 84 228 158 C231 212 162 224 156 280" fill="none" stroke="${INK}" stroke-width="54" stroke-linecap="round"/><ellipse cx="156" cy="360" rx="31" ry="27" fill="${INK}"/>`
const whites = (l, r, rx, ry) =>
  `<ellipse cx="${l[0]}" cy="${l[1]}" rx="${rx}" ry="${ry}" fill="#fff" stroke="${INK}" stroke-width="6"/><ellipse cx="${r[0]}" cy="${r[1]}" rx="${rx}" ry="${ry}" fill="#fff" stroke="${INK}" stroke-width="6"/>`

const EYES = {
  curious:
    whites([136, 86], [196, 84], 33, 39) +
    `<circle cx="148" cy="84" r="13" fill="${INK}"/><circle cx="208" cy="82" r="13" fill="${INK}"/><circle cx="153" cy="79" r="4" fill="#fff"/><circle cx="213" cy="77" r="4" fill="#fff"/>`,
  happy:
    whites([136, 86], [196, 84], 33, 39) +
    `<path d="M116 98 Q136 66 156 98" fill="none" stroke="${INK}" stroke-width="8" stroke-linecap="round"/><path d="M176 96 Q196 64 216 96" fill="none" stroke="${INK}" stroke-width="8" stroke-linecap="round"/>`,
  careful:
    whites([134, 82], [198, 80], 37, 44) + `<circle cx="134" cy="84" r="6" fill="${INK}"/><circle cx="198" cy="82" r="6" fill="${INK}"/>`,
}

export function face(mood = 'curious') {
  return `<svg viewBox="62 30 206 362" role="img" aria-label="WhatHappened question mark, ${mood}">${BODY}${EYES[mood] ?? EYES.curious}</svg>`
}

export const moodFor = (tag) => (tag === 'careful' ? 'careful' : 'happy')
