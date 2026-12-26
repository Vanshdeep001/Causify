/* palette.js — colours an element can be saved with
 *
 * The first ink follows the sheet: dark on paper, light on the night sheet. It
 * keeps the value the board has always stored, so older drawings stay legible
 * on both. */

export const INK = '#1e293b';

export const INKS = [
  { value: INK, paint: 'var(--wb-ink)', label: 'Ink' },
  { value: '#6366f1', paint: '#7b7ef5', label: 'Indigo' },
  { value: '#3b82f6', paint: '#3b82f6', label: 'Blue' },
  { value: '#10b981', paint: '#10b981', label: 'Green' },
  { value: '#f59e0b', paint: '#f59e0b', label: 'Orange' },
  { value: '#ef4444', paint: '#ef4444', label: 'Red' },
];

export const paintOf = (color) => {
  const c = (color || INK).toLowerCase();
  if (c === '#ffffff') return 'var(--wb-ink)';
  return INKS.find((i) => i.value === c)?.paint || color;
};

export const STICKIES = [
  { id: 'yellow', bg: '#fef08a', text: '#854d0e', label: 'Yellow' },
  { id: 'orange', bg: '#fed7aa', text: '#9a3412', label: 'Orange' },
  { id: 'pink', bg: '#fbcfe8', text: '#9d174d', label: 'Pink' },
  { id: 'blue', bg: '#bfdbfe', text: '#1e40af', label: 'Blue' },
  { id: 'green', bg: '#bbf7d0', text: '#166534', label: 'Green' },
];
