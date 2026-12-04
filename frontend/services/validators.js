export const PRIORITY_PRESETS = Object.freeze({
  Detailed: { title_min_words: 6, title_max_chars: 180, desc_min_words: 6, desc_max_chars: 180 },
  Balanced: { title_min_words: 5, title_max_chars: 165, desc_min_words: 5, desc_max_chars: 165 },
  Less: { title_min_words: 4, title_max_chars: 150, desc_min_words: 4, desc_max_chars: 150 }
});

export const MEDIA_EXTENSIONS = Object.freeze([
  '.jpg',
  '.jpeg',
  '.png',
  '.tiff',
  '.tif',
  '.psd',
  '.svg',
  '.eps',
  '.ai',
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.flv',
  '.wmv',
  '.mpeg',
  '.mpg',
  '.m2ts',
  '.asf',
  '.dv',
  '.gif',
  '.3gp'
]);

export const PLATFORM_SUPPORTED_EXTENSIONS = Object.freeze({
  adobe_stock: Object.freeze(['.ai', '.eps', '.svg', '.jpg', '.jpeg', '.png', '.mov', '.mp4', '.mpg', '.mpeg']),
  shutterstock: Object.freeze(['.eps', '.jpg', '.jpeg', '.tiff', '.tif', '.mov', '.mp4']),
  '123rf': Object.freeze(['.eps', '.jpg', '.jpeg', '.mov', '.mp4', '.wmv', '.avi', '.m2ts']),
  vecteezy: Object.freeze(['.eps', '.jpg', '.jpeg', '.png', '.psd', '.mov', '.mp4']),
  depositphotos: Object.freeze([
    '.eps',
    '.ai',
    '.jpg',
    '.jpeg',
    '.png',
    '.mov',
    '.mp4',
    '.mpg',
    '.mpeg',
    '.avi',
    '.wmv',
    '.asf',
    '.dv',
    '.flv'
  ]),
  miricanvas: Object.freeze(['.svg', '.jpg', '.jpeg', '.png', '.mp4', '.gif'])
});

export const VIDEO_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.flv',
  '.wmv',
  '.mpeg',
  '.mpg',
  '.m2ts',
  '.asf',
  '.dv',
  '.3gp'
]);

export const VECTEEZY_LICENSES = Object.freeze(['pro', 'free', 'editorial']);

export const MIRICANVAS_TIERS = Object.freeze(['Premium', 'Standard']);

export const MIRICANVAS_CONTENT_TYPES = Object.freeze([
  'Photo',
  'Photo (cut-out)',
  'SVG element',
  'PNG element',
  'Background',
  'Video',
  'None'
]);

export const ISO_3166_COUNTRIES = Object.freeze(
  [
    ['AD', 'Andorra'],
    ['AE', 'United Arab Emirates'],
    ['AF', 'Afghanistan'],
    ['AG', 'Antigua & Barbuda'],
    ['AI', 'Anguilla'],
    ['AL', 'Albania'],
    ['AM', 'Armenia'],
    ['AO', 'Angola'],
    ['AQ', 'Antarctica'],
    ['AR', 'Argentina'],
    ['AS', 'American Samoa'],
    ['AT', 'Austria'],
    ['AU', 'Australia'],
    ['AW', 'Aruba'],
    ['AX', 'Aland Islands'],
    ['AZ', 'Azerbaijan'],
    ['BA', 'Bosnia & Herzegovina'],
    ['BB', 'Barbados'],
    ['BD', 'Bangladesh'],
    ['BE', 'Belgium'],
    ['BF', 'Burkina Faso'],
    ['BG', 'Bulgaria'],
    ['BH', 'Bahrain'],
    ['BI', 'Burundi'],
    ['BJ', 'Benin'],
    ['BL', 'Saint Barthelemy'],
    ['BM', 'Bermuda'],
    ['BN', 'Brunei'],
    ['BO', 'Bolivia'],
    ['BQ', 'Caribbean Netherlands'],
    ['BR', 'Brazil'],
    ['BS', 'Bahamas'],
    ['BT', 'Bhutan'],
    ['BV', 'Bouvet Island'],
    ['BW', 'Botswana'],
    ['BY', 'Belarus'],
    ['BZ', 'Belize'],
    ['CA', 'Canada'],
    ['CC', 'Cocos (Keeling) Islands'],
    ['CD', 'Congo - Kinshasa'],
    ['CF', 'Central African Republic'],
    ['CG', 'Congo - Brazzaville'],
    ['CH', 'Switzerland'],
    ['CI', "Cote d'Ivoire"],
    ['CK', 'Cook Islands'],
    ['CL', 'Chile'],
    ['CM', 'Cameroon'],
    ['CN', 'China'],
    ['CO', 'Colombia'],
    ['CR', 'Costa Rica'],
    ['CU', 'Cuba'],
    ['CV', 'Cape Verde'],
    ['CW', 'Curacao'],
    ['CX', 'Christmas Island'],
    ['CY', 'Cyprus'],
    ['CZ', 'Czechia'],
    ['DE', 'Germany'],
    ['DJ', 'Djibouti'],
    ['DK', 'Denmark'],
    ['DM', 'Dominica'],
    ['DO', 'Dominican Republic'],
    ['DZ', 'Algeria'],
    ['EC', 'Ecuador'],
    ['EE', 'Estonia'],
    ['EG', 'Egypt'],
    ['EH', 'Western Sahara'],
    ['ER', 'Eritrea'],
    ['ES', 'Spain'],
    ['ET', 'Ethiopia'],
    ['FI', 'Finland'],
    ['FJ', 'Fiji'],
    ['FK', 'Falkland Islands'],
    ['FM', 'Micronesia'],
    ['FO', 'Faroe Islands'],
    ['FR', 'France'],
    ['GA', 'Gabon'],
    ['GB', 'United Kingdom'],
    ['GD', 'Grenada'],
    ['GE', 'Georgia'],
    ['GF', 'French Guiana'],
    ['GG', 'Guernsey'],
    ['GH', 'Ghana'],
    ['GI', 'Gibraltar'],
    ['GL', 'Greenland'],
    ['GM', 'Gambia'],
    ['GN', 'Guinea'],
    ['GP', 'Guadeloupe'],
    ['GQ', 'Equatorial Guinea'],
    ['GR', 'Greece'],
    ['GS', 'South Georgia & South Sandwich Islands'],
    ['GT', 'Guatemala'],
    ['GU', 'Guam'],
    ['GW', 'Guinea-Bissau'],
    ['GY', 'Guyana'],
    ['HK', 'Hong Kong SAR China'],
    ['HM', 'Heard & McDonald Islands'],
    ['HN', 'Honduras'],
    ['HR', 'Croatia'],
    ['HT', 'Haiti'],
    ['HU', 'Hungary'],
    ['ID', 'Indonesia'],
    ['IE', 'Ireland'],
    ['IL', 'Israel'],
    ['IM', 'Isle of Man'],
    ['IN', 'India'],
    ['IO', 'British Indian Ocean Territory'],
    ['IQ', 'Iraq'],
    ['IR', 'Iran'],
    ['IS', 'Iceland'],
    ['IT', 'Italy'],
    ['JE', 'Jersey'],
    ['JM', 'Jamaica'],
    ['JO', 'Jordan'],
    ['JP', 'Japan'],
    ['KE', 'Kenya'],
    ['KG', 'Kyrgyzstan'],
    ['KH', 'Cambodia'],
    ['KI', 'Kiribati'],
    ['KM', 'Comoros'],
    ['KN', 'St. Kitts & Nevis'],
    ['KP', 'North Korea'],
    ['KR', 'South Korea'],
    ['KW', 'Kuwait'],
    ['KY', 'Cayman Islands'],
    ['KZ', 'Kazakhstan'],
    ['LA', 'Laos'],
    ['LB', 'Lebanon'],
    ['LC', 'St. Lucia'],
    ['LI', 'Liechtenstein'],
    ['LK', 'Sri Lanka'],
    ['LR', 'Liberia'],
    ['LS', 'Lesotho'],
    ['LT', 'Lithuania'],
    ['LU', 'Luxembourg'],
    ['LV', 'Latvia'],
    ['LY', 'Libya'],
    ['MA', 'Morocco'],
    ['MC', 'Monaco'],
    ['MD', 'Moldova'],
    ['ME', 'Montenegro'],
    ['MF', 'St. Martin'],
    ['MG', 'Madagascar'],
    ['MH', 'Marshall Islands'],
    ['MK', 'North Macedonia'],
    ['ML', 'Mali'],
    ['MM', 'Myanmar (Burma)'],
    ['MN', 'Mongolia'],
    ['MO', 'Macao SAR China'],
    ['MP', 'Northern Mariana Islands'],
    ['MQ', 'Martinique'],
    ['MR', 'Mauritania'],
    ['MS', 'Montserrat'],
    ['MT', 'Malta'],
    ['MU', 'Mauritius'],
    ['MV', 'Maldives'],
    ['MW', 'Malawi'],
    ['MX', 'Mexico'],
    ['MY', 'Malaysia'],
    ['MZ', 'Mozambique'],
    ['NA', 'Namibia'],
    ['NC', 'New Caledonia'],
    ['NE', 'Niger'],
    ['NF', 'Norfolk Island'],
    ['NG', 'Nigeria'],
    ['NI', 'Nicaragua'],
    ['NL', 'Netherlands'],
    ['NO', 'Norway'],
    ['NP', 'Nepal'],
    ['NR', 'Nauru'],
    ['NU', 'Niue'],
    ['NZ', 'New Zealand'],
    ['OM', 'Oman'],
    ['PA', 'Panama'],
    ['PE', 'Peru'],
    ['PF', 'French Polynesia'],
    ['PG', 'Papua New Guinea'],
    ['PH', 'Philippines'],
    ['PK', 'Pakistan'],
    ['PL', 'Poland'],
    ['PM', 'St. Pierre & Miquelon'],
    ['PN', 'Pitcairn Islands'],
    ['PR', 'Puerto Rico'],
    ['PS', 'Palestinian Territories'],
    ['PT', 'Portugal'],
    ['PW', 'Palau'],
    ['PY', 'Paraguay'],
    ['QA', 'Qatar'],
    ['RE', 'Reunion'],
    ['RO', 'Romania'],
    ['RS', 'Serbia'],
    ['RU', 'Russia'],
    ['RW', 'Rwanda'],
    ['SA', 'Saudi Arabia'],
    ['SB', 'Solomon Islands'],
    ['SC', 'Seychelles'],
    ['SD', 'Sudan'],
    ['SE', 'Sweden'],
    ['SG', 'Singapore'],
    ['SH', 'St. Helena'],
    ['SI', 'Slovenia'],
    ['SJ', 'Svalbard & Jan Mayen'],
    ['SK', 'Slovakia'],
    ['SL', 'Sierra Leone'],
    ['SM', 'San Marino'],
    ['SN', 'Senegal'],
    ['SO', 'Somalia'],
    ['SR', 'Suriname'],
    ['SS', 'South Sudan'],
    ['ST', 'Sao Tome & Principe'],
    ['SV', 'El Salvador'],
    ['SX', 'Sint Maarten'],
    ['SY', 'Syria'],
    ['SZ', 'Eswatini'],
    ['TC', 'Turks & Caicos Islands'],
    ['TD', 'Chad'],
    ['TF', 'French Southern Territories'],
    ['TG', 'Togo'],
    ['TH', 'Thailand'],
    ['TJ', 'Tajikistan'],
    ['TK', 'Tokelau'],
    ['TL', 'Timor-Leste'],
    ['TM', 'Turkmenistan'],
    ['TN', 'Tunisia'],
    ['TO', 'Tonga'],
    ['TR', 'Turkiye'],
    ['TT', 'Trinidad & Tobago'],
    ['TV', 'Tuvalu'],
    ['TW', 'Taiwan'],
    ['TZ', 'Tanzania'],
    ['UA', 'Ukraine'],
    ['UG', 'Uganda'],
    ['UM', 'U.S. Outlying Islands'],
    ['US', 'United States'],
    ['UY', 'Uruguay'],
    ['UZ', 'Uzbekistan'],
    ['VA', 'Vatican City'],
    ['VC', 'St. Vincent & Grenadines'],
    ['VE', 'Venezuela'],
    ['VG', 'British Virgin Islands'],
    ['VI', 'U.S. Virgin Islands'],
    ['VN', 'Vietnam'],
    ['VU', 'Vanuatu'],
    ['WF', 'Wallis & Futuna'],
    ['WS', 'Samoa'],
    ['YE', 'Yemen'],
    ['YT', 'Mayotte'],
    ['ZA', 'South Africa'],
    ['ZM', 'Zambia'],
    ['ZW', 'Zimbabwe']
  ].map(([code, name]) => Object.freeze({ code, name, value: code, label: `${code} - ${name}` }))
);

export const PIPELINE_STEP_BADGES = Object.freeze({
  prepare_media: Object.freeze({ label: 'Preparing', tone: 'teal' }),
  ai_completion: Object.freeze({ label: 'Generating', tone: 'teal' }),
  sanitize: Object.freeze({ label: 'Formatting', tone: 'teal' }),
  copy_output: Object.freeze({ label: 'Saving', tone: 'teal' }),
  embed_exif: Object.freeze({ label: 'Embedding', tone: 'teal' })
});

export function extractFileExtension(filenameOrExt) {
  const raw = String(filenameOrExt || '').trim().toLowerCase();
  if (!raw) {
    return '';
  }
  const base = raw.split(/[\\/]/).pop() || '';
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx === -1) {
    return raw.startsWith('.') ? raw : `.${base}`;
  }
  const ext = base.slice(dotIdx);
  return ext === '.' ? '' : ext;
}

export function isExtensionSupportedForPlatform(platform, filenameOrExt) {
  const key = String(platform || '').trim().toLowerCase();
  const allowed = PLATFORM_SUPPORTED_EXTENSIONS[key];
  if (!allowed) {
    return false;
  }
  const ext = extractFileExtension(filenameOrExt);
  return Boolean(ext && allowed.includes(ext));
}

const EDITORIAL_MONTH_NAMES = Object.freeze([
  '',
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
]);
const EDITORIAL_ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const EDITORIAL_DATELINE_PREFIX_RE =
  /^[^\r\n]{1,180}?\s-\s(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+[1-9]\d?\s+\d{4}:\s*/;

export function detectMiriCanvasContentType(extensionOrFilename) {
  const ext = extractFileExtension(extensionOrFilename);
  if (ext === '.jpg' || ext === '.jpeg') {
    return 'Photo';
  }
  if (ext === '.png') {
    return 'PNG element';
  }
  if (ext === '.svg' || ext === '.eps' || ext === '.ai') {
    return 'SVG element';
  }
  if (VIDEO_EXTENSIONS.has(ext) && ext !== '.gif') {
    return 'Video';
  }
  return 'None';
}

export function formatEditorialDateLabel(rawDate) {
  const cleaned = String(rawDate || '').trim();
  const match = EDITORIAL_ISO_DATE_RE.exec(cleaned);
  if (!match) {
    return '';
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) {
    return '';
  }
  const dt = new Date(0);
  dt.setUTCFullYear(year, month - 1, day);
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return '';
  }
  return `${EDITORIAL_MONTH_NAMES[month]} ${day} ${year}`;
}

export function stripShutterstockEditorialPrefix(description) {
  let text = String(description || '').trim();
  while (true) {
    const updated = text.replace(EDITORIAL_DATELINE_PREFIX_RE, '').trimStart();
    if (updated === text) {
      return text;
    }
    text = updated;
  }
}

export function formatShutterstockEditorialDescription(
  description,
  { editorial = 'no', location = '', editorialDate = '' } = {}
) {
  const baseClean = stripShutterstockEditorialPrefix(description);
  const isEditorial = String(editorial || '').trim().toLowerCase() === 'yes';
  const cleanLoc = String(location || '').trim();
  const dateLabel = formatEditorialDateLabel(editorialDate);
  if (isEditorial && cleanLoc && dateLabel) {
    return baseClean ? `${cleanLoc} - ${dateLabel}: ${baseClean}` : `${cleanLoc} - ${dateLabel}:`;
  }
  return baseClean;
}

export function stripFileExtension(filename) {
  const base = String(filename || '').trim().split(/[\\/]/).pop() || '';
  const dotIdx = base.lastIndexOf('.');
  return dotIdx > 0 ? base.slice(0, dotIdx) : base;
}

export function resolveDefaultCsvOutputDir(baseDir) {
  const raw = String(baseDir || '').trim().replace(/[\\/]+$/, '');
  if (!raw) {
    return '';
  }
  const parts = raw.split(/[\\/]/).filter(Boolean);
  const last = parts[parts.length - 1] || '';
  if (last.toLowerCase() === 'output_csv') {
    return raw;
  }
  const sep = raw.includes('\\') ? '\\' : '/';
  return `${raw}${sep}output_csv`;
}

function readMetaValue(meta, ...keys) {
  if (!meta || typeof meta !== 'object') {
    return undefined;
  }
  const lowered = new Map();
  for (const [k, v] of Object.entries(meta)) {
    const cleanKey = String(k || '').trim().toLowerCase();
    if (cleanKey && v !== undefined && v !== null) {
      lowered.set(cleanKey, String(v).trim());
    }
  }
  for (const key of keys) {
    const hit = lowered.get(String(key).toLowerCase());
    if (hit !== undefined) {
      return hit;
    }
  }
  return undefined;
}

function normalizeYesNo(raw, fallback = 'no') {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (!clean) {
    return fallback;
  }
  if (clean === 'yes' || clean === 'y' || clean === 'true' || clean === '1') {
    return 'yes';
  }
  if (clean === 'no' || clean === 'n' || clean === 'false' || clean === '0') {
    return 'no';
  }
  return fallback;
}

export function resolveItemPlatformMeta(item = {}, settings = {}) {
  const meta = item?.platform_meta && typeof item.platform_meta === 'object' ? item.platform_meta : {};
  const ext = extractFileExtension(item?.extension || item?.filename || item?.output_path || item?.source_path || '');
  const isVector = String(item?.media_type || '').toLowerCase() === 'vector' || ext === '.svg' || ext === '.eps' || ext === '.ai';

  const adobeReleases = String(
    readMetaValue(meta, 'adobe_releases', 'releases_adobe_stock', 'adobe_stock_releases', 'releases') ?? ''
  ).trim();

  const ssEditorial = normalizeYesNo(
    readMetaValue(meta, 'shutterstock_editorial', 'editorial_shutterstock'),
    'no'
  );
  const ssMature = normalizeYesNo(
    readMetaValue(
      meta,
      'shutterstock_mature',
      'shutterstock_mature_content',
      'mature_content_shutterstock',
      'mature_shutterstock'
    ),
    'no'
  );
  const ssIllustration = normalizeYesNo(
    readMetaValue(meta, 'shutterstock_illustration', 'illustration_shutterstock'),
    isVector ? 'yes' : 'no'
  );
  const ssEditorialLocation = String(
    readMetaValue(meta, 'shutterstock_editorial_location', 'editorial_location') || ''
  ).trim();
  const ssEditorialDate = String(
    readMetaValue(meta, 'shutterstock_editorial_date', 'editorial_date') || ''
  ).trim();

  const rawCountry = String(
    readMetaValue(meta, 'country_123rf', '123rf_country') || settings?.country_123rf || 'ID'
  ).trim().toUpperCase();
  const country123rf = rawCountry || 'ID';

  const rawLicense = String(
    readMetaValue(meta, 'vecteezy_license', 'license_vecteezy') || 'pro'
  ).trim().toLowerCase();
  const vecteezyLicense = VECTEEZY_LICENSES.includes(rawLicense) ? rawLicense : 'pro';

  const dpNudity = normalizeYesNo(
    readMetaValue(meta, 'depositphotos_nudity', 'nudity_depositphotos'),
    'no'
  );
  const dpEditorial = normalizeYesNo(
    readMetaValue(meta, 'depositphotos_editorial', 'editorial_depositphotos'),
    'no'
  );

  const rawTier = String(
    readMetaValue(meta, 'miricanvas_tier', 'tier_miricanvas') || 'Premium'
  ).trim().toLowerCase();
  const miriTier = rawTier === 'standard' ? 'Standard' : 'Premium';

  const rawContentType = String(
    readMetaValue(meta, 'miricanvas_content_type', 'content_type_miricanvas', 'miricanvas_contenttype') || ''
  ).trim();
  const matchedContentType = MIRICANVAS_CONTENT_TYPES.find(
    (entry) => entry.toLowerCase() === rawContentType.toLowerCase()
  );
  const miriContentType = matchedContentType || detectMiriCanvasContentType(ext);

  return {
    adobe_releases: adobeReleases,
    shutterstock_editorial: ssEditorial,
    shutterstock_editorial_location: ssEditorialLocation,
    shutterstock_editorial_date: ssEditorialDate,
    shutterstock_mature: ssMature,
    shutterstock_illustration: ssIllustration,
    country_123rf: country123rf,
    vecteezy_license: vecteezyLicense,
    depositphotos_nudity: dpNudity,
    depositphotos_editorial: dpEditorial,
    miricanvas_tier: miriTier,
    miricanvas_content_type: miriContentType
  };
}

export const ADOBE_CATEGORIES = Object.freeze([
  { value: '1', label: '1. Animals' },
  { value: '2', label: '2. Buildings and Architecture' },
  { value: '3', label: '3. Business' },
  { value: '4', label: '4. Drinks' },
  { value: '5', label: '5. The Environment' },
  { value: '6', label: '6. States of Mind' },
  { value: '7', label: '7. Food' },
  { value: '8', label: '8. Graphic Resources' },
  { value: '9', label: '9. Hobbies and Leisure' },
  { value: '10', label: '10. Industry' },
  { value: '11', label: '11. Landscapes' },
  { value: '12', label: '12. Lifestyle' },
  { value: '13', label: '13. People' },
  { value: '14', label: '14. Plants and Flowers' },
  { value: '15', label: '15. Culture and Religion' },
  { value: '16', label: '16. Science' },
  { value: '17', label: '17. Social Issues' },
  { value: '18', label: '18. Sports' },
  { value: '19', label: '19. Technology' },
  { value: '20', label: '20. Transport' },
  { value: '21', label: '21. Travel' }
]);

export const SHUTTERSTOCK_IMAGE_CATEGORIES = Object.freeze([
  'Abstract',
  'Animals/Wildlife',
  'Arts',
  'Backgrounds/Textures',
  'Beauty/Fashion',
  'Buildings/Landmarks',
  'Business/Finance',
  'Celebrities',
  'Education',
  'Food and drink',
  'Healthcare/Medical',
  'Holidays',
  'Industrial',
  'Interiors',
  'Miscellaneous',
  'Nature',
  'Objects',
  'Parks/Outdoor',
  'People',
  'Religion',
  'Science',
  'Signs/Symbols',
  'Sports/Recreation',
  'Technology',
  'Transportation',
  'Vintage'
]);

export const SHUTTERSTOCK_VIDEO_CATEGORIES = Object.freeze([
  'Animals/Wildlife',
  'Arts',
  'Backgrounds/Textures',
  'Buildings/Landmarks',
  'Business/Finance',
  'Education',
  'Food and drink',
  'Healthcare/Medical',
  'Holidays',
  'Industrial',
  'Nature',
  'Objects',
  'People',
  'Religion',
  'Science',
  'Signs/Symbols',
  'Sports/Recreation',
  'Technology',
  'Transportation'
]);

export const EXPORT_PLATFORMS = Object.freeze([
  { id: 'adobe_stock', label: 'Adobe Stock', filename: 'adobe_stock_export.csv' },
  { id: 'shutterstock', label: 'Shutterstock', filename: 'shutterstock_export.csv' },
  { id: '123rf', label: '123RF', filename: '123rf_export.csv' },
  { id: 'vecteezy', label: 'Vecteezy', filename: 'vecteezy_export.csv' },
  { id: 'depositphotos', label: 'Depositphotos', filename: 'depositphotos_export.csv' },
  { id: 'miricanvas', label: 'Miri Canvas', filename: 'miri_canvas_export.csv' }
]);

export const DEFAULT_SETTINGS = Object.freeze({
  input_dir: '',
  output_dir: '',
  delay: 10,
  workers: 3,
  rename: false,
  auto_kategori: true,
  auto_foldering: false,
  auto_retry: true,
  embedding: 'Enable',
  embed_png_xmp: false,
  move_processed_originals: false,
  skip_move_originals_confirm: false,
  auto_detect_mature_nudity: false,
  editorial_content: false,
  editorial_location: '',
  editorial_date: '',
  country_123rf: 'ID',
  auto_export_csv: true,
  csv_export_platforms: EXPORT_PLATFORMS.map((p) => p.id),
  provider: 'Gemini',
  custom_base_url: '',
  model: '',
  api_keys_by_provider: {},
  models_by_provider: {},
  selected_model_by_provider: {},
  keyword_count: 49,
  priority: 'Detailed',
  hint: '',
  custom_instruction: '',
  inject_keywords: '',
  title_min_words: 6,
  title_max_chars: 180,
  desc_min_words: 6,
  desc_max_chars: 180,
  custom_title_min: 6,
  custom_title_max: 180,
  custom_desc_min: 6,
  custom_desc_max: 180,
  vision_max_edge_px: 1024,
  vision_jpeg_quality: 82
});

export const NUMERIC_BOUNDS = Object.freeze({
  delay: [0, 3600],
  workers: [1, 100],
  keyword_count: [5, 50],
  title_min_words: [1, 50],
  title_max_chars: [20, 300],
  desc_min_words: [1, 100],
  desc_max_chars: [20, 1000],
  custom_title_min: [1, 50],
  custom_title_max: [20, 300],
  custom_desc_min: [1, 100],
  custom_desc_max: [20, 1000],
  vision_max_edge_px: [512, 2048],
  vision_jpeg_quality: [50, 95]
});

export function clampNumber(value, min, max, fallback = min) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}

export function validateNumericBounds(settings = {}) {
  const errors = [];
  for (const [key, [min, max]] of Object.entries(NUMERIC_BOUNDS)) {
    if (settings[key] === undefined || settings[key] === null) {
      continue;
    }
    const num = Number(settings[key]);
    if (!Number.isFinite(num) || num < min || num > max) {
      errors.push(`${key} must be between ${min} and ${max}`);
    }
  }
  return { valid: errors.length === 0, errors };
}

export function validateCustomBaseUrlClient(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: true, url: '' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'Custom Base URL must be a valid http:// or https:// URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'Custom Base URL scheme must be http: or https:' };
  }
  return { valid: true, url: trimmed };
}

/**
 * Split multi-line or comma-separated API keys while preserving non-empty order.
 */
export function parseApiKeysInput(rawText) {
  const seen = new Set();
  const result = [];
  for (const chunk of String(rawText || '').split(/[\r\n,]+/)) {
    const trimmed = chunk.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * Parse comma-separated keywords preserving multi-word phrases cleanly.
 */
export function parseKeywordsText(rawText) {
  const seen = new Set();
  const result = [];
  for (const chunk of String(rawText || '').split(',')) {
    const trimmed = chunk.trim();
    if (!trimmed) {
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    result.push(trimmed);
  }
  return result;
}

export function countWords(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

export function normalizeStatusBadge(rawStatus, rawPipelineStep = '') {
  const status = String(rawStatus || '').trim().toLowerCase();
  const stepKey = String(rawPipelineStep || '').trim().toLowerCase();
  if ((status === 'running' || status === 'processing') && stepKey && PIPELINE_STEP_BADGES[stepKey]) {
    return PIPELINE_STEP_BADGES[stepKey];
  }
  if (PIPELINE_STEP_BADGES[status]) {
    return PIPELINE_STEP_BADGES[status];
  }
  const map = {
    ready: { label: 'Ready', tone: 'neutral' },
    pending: { label: 'Pending', tone: 'neutral' },
    queued: { label: 'Queued', tone: 'neutral' },
    completed: { label: 'Completed', tone: 'green' },
    done: { label: 'Completed', tone: 'green' },
    exif_ok: { label: 'Embedded', tone: 'green' },
    written: { label: 'Embedded', tone: 'green' },
    running: { label: 'Running', tone: 'teal' },
    processing: { label: 'Processing', tone: 'teal' },
    ai_generating: { label: 'Generating', tone: 'teal' },
    preparing: { label: 'Preparing', tone: 'teal' },
    exif_embedding: { label: 'Embedding', tone: 'teal' },
    stopping: { label: 'Stopping', tone: 'amber' },
    stopped: { label: 'Stopped', tone: 'amber' },
    skipped: { label: 'Skipped', tone: 'amber' },
    skipped_unsupported: { label: 'Unsupported', tone: 'neutral' },
    skipped_disabled: { label: 'Disabled', tone: 'neutral' },
    skipped_csv_only: { label: 'CSV Only', tone: 'neutral' },
    no_metadata: { label: 'No Metadata', tone: 'neutral' },
    cancelled: { label: 'Cancelled', tone: 'amber' },
    interrupted: { label: 'Interrupted', tone: 'amber' },
    partial_failed: { label: 'Partial Failed', tone: 'amber' },
    completed_with_errors: { label: 'Completed w/ Errors', tone: 'amber' },
    failed: { label: 'Failed', tone: 'red' },
    exif_failed: { label: 'EXIF Failed', tone: 'red' },
    exif_timeout: { label: 'EXIF Timeout', tone: 'red' },
    exiftool_not_found: { label: 'No ExifTool', tone: 'amber' },
    aborted: { label: 'Aborted', tone: 'red' }
  };
  return map[status] || { label: status ? status.replaceAll('_', ' ') : 'Idle', tone: 'neutral' };
}

export function isTerminalJobStatus(status) {
  const s = String(status || '').toLowerCase();
  return [
    'completed',
    'partial_failed',
    'completed_with_errors',
    'failed',
    'stopped',
    'cancelled',
    'aborted',
    'interrupted'
  ].includes(s);
}

export function isActiveJobStatus(status) {
  const s = String(status || '').toLowerCase();
  return ['pending', 'queued', 'running', 'stopping'].includes(s);
}
