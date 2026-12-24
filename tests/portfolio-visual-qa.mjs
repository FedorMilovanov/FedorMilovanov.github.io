import { chromium, firefox, webkit } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';

const browserName = process.env.BROWSER;
const locale = process.env.LOCALE;
const viewportName = process.env.VIEWPORT_NAME;
const width = Number(process.env.VIEWPORT_WIDTH);
const height = Number(process.env.VIEWPORT_HEIGHT);
const baseUrl = process.env.BASE_URL ?? 'http://127.0.0.1:4173';
const engine = { chromium, firefox, webkit }[browserName];
if (!engine) throw new Error(`Unsupported browser: ${browserName}`);

const browser = await engine.launch({ headless: true });
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });

try {
  const pagePath = locale === 'ru' ? '/portfolio/' : '/portfolio/en/';
  const response = await page.goto(baseUrl + pagePath, { waitUntil: 'networkidle', timeout: 45000 });
  if (!response?.ok()) throw new Error(`HTTP response: ${response?.status()}`);

  await page.evaluate(async () => {
    const images = [...document.images];
    for (const image of images) image.loading = 'eager';
    await Promise.all(images.map(image => image.decode().catch(() => null)));
  });

  const result = await page.evaluate(() => {
    const images = [...document.images].map(image => ({
      src: image.getAttribute('src'),
      loaded: image.complete && image.naturalWidth > 0,
      alt: image.getAttribute('alt') ?? ''
    }));
    const ids = [...document.querySelectorAll('[id]')].map(element => element.id);
    const duplicateIds = ids.filter((id, index) => ids.indexOf(id) !== index);
    const missingAnchors = [...document.querySelectorAll('a[href^="#"]')]
      .map(anchor => anchor.getAttribute('href').slice(1))
      .filter(id => id && !document.getElementById(id));
    const filmCards = document.querySelectorAll('.film').length;
    const hero = document.querySelector('.hero');
    return {
      title: document.title,
      lang: document.documentElement.lang,
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
      projectCovers: [...document.querySelectorAll('#projects .project-cover')].map(image => ({
        src: image.getAttribute('src'),
        objectFit: getComputedStyle(image).objectFit,
        aspectRatio: Number((image.getBoundingClientRect().width / image.getBoundingClientRect().height).toFixed(3))
      })),
      filmCards,
      images,
      duplicateIds,
      missingAnchors,
      heroHeight: hero ? Math.ceil(hero.getBoundingClientRect().height) : null,
      h1Count: document.querySelectorAll('h1').length,
      mainLandmark: !!document.querySelector('main')
    };
  });

  if (result.lang !== locale) throw new Error(`Expected html lang=${locale}, got ${result.lang}`);
  if (!result.title.trim()) throw new Error('Missing document title');
  if (result.filmCards !== 5) throw new Error(`Expected 5 film cards, got ${result.filmCards}`);
  if (result.projectCovers.length !== 4) throw new Error(`Expected 4 project covers, got ${result.projectCovers.length}`);
  const croppedCovers = result.projectCovers.filter(image => image.objectFit !== 'contain' || Math.abs(image.aspectRatio - 1.6) > 0.03);
  if (croppedCovers.length) throw new Error(`Project screenshots are clipped or distorted: ${JSON.stringify(croppedCovers)}`);
  if (result.horizontalOverflow) throw new Error('Horizontal overflow detected');
  if (result.duplicateIds.length) throw new Error(`Duplicate IDs: ${result.duplicateIds.join(', ')}`);
  if (result.missingAnchors.length) throw new Error(`Broken anchors: ${result.missingAnchors.join(', ')}`);
  if (result.h1Count !== 1) throw new Error(`Expected one H1, got ${result.h1Count}`);
  if (!result.mainLandmark) throw new Error('Missing main landmark');
  const brokenImages = result.images.filter(image => !image.loaded);
  if (brokenImages.length) throw new Error(`Broken images: ${brokenImages.map(image => image.src).join(', ')}`);
  const missingAlt = result.images.filter(image => !image.alt || !image.alt.trim());
  if (missingAlt.length) throw new Error(`Images without meaningful alt text: ${missingAlt.map(image => image.src).join(', ')}`);
  if (errors.length) throw new Error(`Browser console/page errors: ${errors.join(' | ')}`);

  const outDir = path.resolve('artifacts/portfolio');
  await fs.mkdir(outDir, { recursive: true });
  await page.screenshot({
    path: path.join(outDir, `${browserName}-${locale}-${viewportName}.png`),
    fullPage: true,
    animations: 'disabled'
  });
  await fs.writeFile(
    path.join(outDir, `${browserName}-${locale}-${viewportName}.json`),
    JSON.stringify({ browser: browserName, locale, viewport: { width, height }, ...result }, null, 2)
  );
  console.log(JSON.stringify({ browser: browserName, locale, viewport: viewportName, ...result }, null, 2));
} finally {
  await browser.close();
}
