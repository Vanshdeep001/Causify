/* The chat's pixel lettering, carried inside the script. As separate files it
 * could fail to load on its own, and the stand-in was a capitals-only face
 * half as wide again: every line shouted and the footer ran into itself. */
import regular from '@fontsource/pixelify-sans/files/pixelify-sans-latin-400-normal.woff2?inline';
import bold from '@fontsource/pixelify-sans/files/pixelify-sans-latin-600-normal.woff2?inline';

[[regular, '400'], [bold, '600']].forEach(([data, weight]) => {
  const face = new FontFace('Mario Pixel', `url(${data})`, { weight });
  document.fonts.add(face);
  face.load().catch((err) => console.warn('[Mario] Could not load the pixel font:', err.message));
});
