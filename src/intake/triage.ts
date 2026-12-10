// On-device understanding of a citizen's message. Runs in the browser with no
// network and no model, in English, Tamil, Hindi, Kannada and romanised
// Tamil/Hindi ("Tanglish", "Hinglish"). It only *suggests*: the citizen sees
// every inference with the words that triggered it and can change any of it.
import { ITEMS, type Item, type Priority } from '../engine/types';

export type Lang = 'en' | 'ta' | 'hi' | 'kn' | 'tanglish';
export const LANGS: Array<{ id: Lang; label: string; speech: string }> = [
  { id: 'en', label: 'English', speech: 'en-IN' },
  { id: 'ta', label: 'தமிழ்', speech: 'ta-IN' },
  { id: 'hi', label: 'हिंदी', speech: 'hi-IN' },
  { id: 'kn', label: 'ಕನ್ನಡ', speech: 'kn-IN' },
  { id: 'tanglish', label: 'Tanglish', speech: 'en-IN' },
];

interface Rule { words: string[]; label: string }

const ITEM_RULES: Record<Item, Rule> = {
  water: { label: 'drinking water', words: ['water', 'drinking', 'thirst', 'thirsty', 'dehydrat', 'thanni', 'thanneer', 'tanni', 'paani', 'pani', 'neeru', 'தண்ணீர்', 'குடிநீர்', 'தண்ணி', 'पानी', 'ನೀರು'] },
  food: { label: 'food', words: ['food', 'hungry', 'hunger', 'meal', 'rice', 'eat', 'milk', 'ration', 'starv', 'saapadu', 'sapadu', 'saapaadu', 'saappadu', 'pasi', 'khana', 'khaana', 'bhookh', 'bhook', 'oota', 'உணவு', 'சாப்பாடு', 'பசி', 'பால்', 'खाना', 'भूख', 'दूध', 'ಊಟ', 'ಆಹಾರ', 'ಹಸಿವು'] },
  medical: { label: 'medical help', words: ['medicine', 'medical', 'injur', 'hurt', 'bleed', 'wound', 'fever', 'insulin', 'tablet', 'doctor', 'first aid', 'sick', 'bp', 'sugar', 'dialysis', 'oxygen', 'fracture', 'marundhu', 'marunthu', 'maruthuvar', 'kaayam', 'kayam', 'jhwar', 'dawa', 'dawai', 'dava', 'chot', 'மருந்து', 'காயம்', 'காய்ச்சல்', 'மருத்துவர்', 'दवा', 'दवाई', 'चोट', 'बुखार', 'डॉक्टर', 'ಔಷಧ', 'ಗಾಯ', 'ಜ್ವರ'] },
  blankets: { label: 'blankets or dry clothes', words: ['blanket', 'cold', 'shiver', 'wet clothes', 'clothes', 'bedsheet', 'porvai', 'thuni', 'kambal', 'kambli', 'kambali', 'போர்வை', 'குளிர்', 'துணி', 'कंबल', 'ठंड', 'कपड़े', 'ಕಂಬಳಿ', 'ಹೊದಿಕೆ', 'ಚಳಿ'] },
};

const CRITICAL: Rule[] = [
  { label: 'people trapped', words: ['trapped', 'stuck', 'cannot get out', "can't get out", 'on the roof', 'terrace', 'rooftop', 'maatikitom', 'maatikittom', 'maatikittu', 'sikkikittom', 'phase gaye', 'fase', 'fanse', 'சிக்கி', 'மாட்டி', 'फंसे', 'ಸಿಕ್ಕಿ'] },
  { label: 'water rising', words: ['water rising', 'rising fast', 'chest deep', 'neck deep', 'waist deep', 'drowning', 'thanni yeruthu', 'thanni eruthu', 'paani badh', 'நீர் உயர', 'தண்ணீர் ஏறு', 'पानी बढ़'] },
  { label: 'serious injury or illness', words: ['bleeding', 'unconscious', 'not breathing', 'breathing problem', 'heart', 'chest pain', 'fracture', 'electric shock', 'snake', 'seizure', 'fits', 'மயக்க', 'ரத்தம்', 'खून', 'बेहोश', 'ಪ್ರಜ್ಞೆ'] },
  { label: 'pregnancy or newborn', words: ['pregnant', 'labour', 'labor pain', 'delivery pain', 'newborn', 'infant', 'baby', 'karbini', 'garbini', 'kuzhandhai', 'kulandhai', 'கர்ப்பிணி', 'குழந்தை', 'गर्भवती', 'बच्चा', 'ಗರ್ಭಿಣಿ', 'ಮಗು'] },
  { label: 'life-critical medicine', words: ['insulin', 'dialysis', 'oxygen', 'ventilator', 'இன்சுலின்', 'इंसुलिन', 'ಇನ್ಸುಲಿನ್'] },
];

const HIGH: Rule[] = [
  { label: 'elderly people', words: ['elderly', 'old age', 'old man', 'old woman', 'grandmother', 'grandfather', 'paati', 'thatha', 'patti', 'dadi', 'nani', 'buzurg', 'வயதான', 'பாட்டி', 'தாத்தா', 'बुजुर्ग', 'ಹಿರಿಯ', 'ಅಜ್ಜಿ'] },
  { label: 'children', words: ['children', 'kids', 'child', 'pasanga', 'kozhandhainga', 'bacche', 'குழந்தைகள்', 'बच्चे', 'ಮಕ್ಕಳು'] },
  { label: 'disability or bedridden', words: ['disabled', 'wheelchair', 'bedridden', 'blind', 'cannot walk', 'handicap', 'मरीज', 'படுத்த'] },
  { label: 'no supplies for a day or more', words: ['since yesterday', 'since morning', 'two days', '2 days', 'no food', 'no water', 'nothing to eat', 'nethu', 'rendu naal', 'kal se', 'நேற்று', 'இரண்டு நாள்', 'कल से', 'ನಿನ್ನೆ'] },
];

const PEOPLE_WORDS = '(?:people|persons|person|members|member|ppl|of us|families|family members|adults|per|peru|pear|log|logon|jan|janar|பேர்|பேர்கள்|நபர்|लोग|जन|ಜನ)';

export interface Understanding {
  items: Item[];
  itemHits: Record<Item, string[]>;
  people: number | null;
  priority: Priority;
  reasons: string[];
  /** Suggested quantity per item for the detected number of people. */
  quantities: Record<Item, number>;
  confident: boolean;
}

function hits(text: string, words: string[]) {
  const found: string[] = [];
  for (const w of words) {
    const latin = /^[\x20-\x7E]+$/.test(w);
    const ok = latin ? new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(text) : text.includes(w);
    if (ok) found.push(w);
  }
  return found;
}

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
  onnu: 1, rendu: 2, moonu: 3, naalu: 4, anju: 5, aaru: 6, ezhu: 7, ettu: 8, ombodhu: 9, pathu: 10,
  ek: 1, do: 2, teen: 3, char: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10, bees: 20,
};

export function detectPeople(text: string): number | null {
  const t = text.toLowerCase().replace(/[०-९]/g, d => String(d.charCodeAt(0) - 0x966)).replace(/[௦-௯]/g, d => String(d.charCodeAt(0) - 0xbe6));
  const num = '(?<![a-z\\d])(\\d{1,5}|' + Object.keys(NUMBER_WORDS).join('|') + ')';
  const near = new RegExp(`${num}\\s*${PEOPLE_WORDS}`, 'iu').exec(t) ?? new RegExp(`(?:family of|we are|total|totally)\\s*${num}`, 'iu').exec(t);
  if (!near) return /\bfamily\b|kudumbam|parivar|குடும்ப|परिवार|ಕುಟುಂಬ/u.test(t) ? 4 : null;
  const v = /^\d+$/.test(near[1]) ? Number(near[1]) : NUMBER_WORDS[near[1]];
  return v >= 1 && v <= 50_000 ? v : null;
}

/** Per-person planning figures, in each item's engine unit. */
export function suggestQuantity(item: Item, people: number): number {
  const p = Math.max(1, Math.min(50_000, Math.round(people)));
  const q = item === 'water' ? p * 4 : item === 'food' ? p : item === 'medical' ? Math.ceil(p / 3) : p;
  return Math.min(5_000, q);
}

export function understand(raw: string): Understanding {
  const text = raw.toLowerCase();
  const itemHits = Object.fromEntries((Object.keys(ITEM_RULES) as Item[]).map(i => [i, hits(text, ITEM_RULES[i].words)])) as Record<Item, string[]>;
  const items = (Object.keys(itemHits) as Item[]).filter(i => itemHits[i].length > 0);
  const people = detectPeople(raw);
  const reasons: string[] = [];
  let priority: Priority = 'normal';
  for (const r of CRITICAL) { const h = hits(text, r.words); if (h.length) { priority = 'critical'; reasons.push(`${r.label} (“${h[0]}”)`); } }
  if (priority !== 'critical') {
    for (const r of HIGH) { const h = hits(text, r.words); if (h.length) { priority = 'high'; reasons.push(`${r.label} (“${h[0]}”)`); } }
    if ((people ?? 0) >= 50) { priority = 'high'; reasons.push(`${people} people affected`); }
  }
  const n = people ?? 1;
  const quantities = Object.fromEntries((Object.keys(ITEMS) as Item[]).map(i => [i, suggestQuantity(i, n)])) as Record<Item, number>;
  return { items, itemHits, people, priority, reasons, quantities, confident: items.length > 0 && people !== null };
}

export const EXAMPLES: Array<{ lang: Lang; label: string; text: string }> = [
  { lang: 'en', label: 'English', text: 'Water is chest deep in our street. 6 people on the terrace including my grandmother who needs insulin. No drinking water since yesterday.' },
  { lang: 'tanglish', label: 'Tanglish', text: 'Engal veetla 12 peru maatikittom, thanni eruthu. Kuzhandhainga irukaanga, saapadu illa nethu la irundhu.' },
  { lang: 'ta', label: 'தமிழ்', text: 'எங்கள் தெருவில் 20 பேர் இருக்கிறோம். குடிநீர் இல்லை, பாட்டிக்கு மருந்து வேண்டும்.' },
  { lang: 'hi', label: 'हिंदी', text: 'हम 8 लोग हैं, कल से खाना और पानी नहीं है। बच्चे और बुजुर्ग हैं।' },
];
