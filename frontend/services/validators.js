export const PRIORITY_PRESETS = Object.freeze({
  Detailed: { title_min_words: 6, title_max_chars: 180, desc_min_words: 6, desc_max_chars: 180 },
  Balanced: { title_min_words: 5, title_max_chars: 165, desc_min_words: 5, desc_max_chars: 165 },
  Less: { title_min_words: 4, title_max_chars: 150, desc_min_words: 4, desc_max_chars: 150 }
});

export const MEDIA_EXTENSIONS = Object.freeze([
  '.jpg',
  '.jpeg',
  '.png',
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
  '.3gp'
]);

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
  'The Arts',
  'Transportation',
  'Vintage'
]);

export const SHUTTERSTOCK_VIDEO_CATEGORIES = Object.freeze([
  'Animals/Wildlife',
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
  'The Arts',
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
  workers: [1, 32],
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

export function normalizeStatusBadge(rawStatus) {
  const status = String(rawStatus || '').trim().toLowerCase();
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
