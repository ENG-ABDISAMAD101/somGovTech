export const DISTRICTS = [
  'Abdiaziz',
  'Bondhere',
  'Daynile',
  'Dharkenley',
  'Hamar Jajab',
  'Hamar Weyne',
  'Hodan',
  'Howlwadaag',
  'Heliwa',
  'Karan',
  'Shangani',
  'Shibis',
  'Waberi',
  'Wadajir',
  'Wardhigley',
  'Yaqshid',
  'Kahda',
] as const

export const MINISTRIES = [
  { id: 'min-finance', name: 'Ministry of Finance', nameSo: 'Wasaaradda Maaliyadda', slug: 'finance' },
  { id: 'min-interior', name: 'Ministry of Interior (Federal Affairs & Reconciliation)', nameSo: 'Wasaaradda Arrimaha Gudaha', slug: 'interior' },
  { id: 'min-transport', name: 'Ministry of Transport & Civil Aviation', nameSo: 'Wasaaradda Gaadiidka iyo Duulista', slug: 'transport' },
  { id: 'min-justice', name: 'Ministry of Justice', nameSo: 'Wasaaradda Cadaaladda', slug: 'justice' },
  { id: 'min-health', name: 'Ministry of Health', nameSo: 'Wasaaradda Caafimaadka', slug: 'health' },
  { id: 'min-education', name: 'Ministry of Education', nameSo: 'Wasaaradda Waxbarashada', slug: 'education' },
  { id: 'min-foreign', name: 'Ministry of Foreign Affairs', nameSo: 'Wasaaradda Arrimaha Dibadda', slug: 'foreign-affairs' },
  { id: 'min-commerce', name: 'Ministry of Commerce & Industry', nameSo: 'Wasaaradda Ganacsiga iyo Warshadaha', slug: 'commerce' },
  { id: 'min-labour', name: 'Ministry of Labour & Social Affairs', nameSo: 'Wasaaradda Shaqada iyo Arrimaha Bulshada', slug: 'labour' },
  { id: 'min-energy', name: 'Ministry of Energy & Water', nameSo: 'Wasaaradda Tamarta iyo Biyaha', slug: 'energy' },
  { id: 'min-comms', name: 'Ministry of Communications & Technology', nameSo: 'Wasaaradda Isgaarsiinta iyo Teknoolajiyada', slug: 'communications' },
  { id: 'min-women', name: 'Ministry of Women & Human Rights', nameSo: 'Wasaaradda Haweenka iyo Xuquuqda Aadanaha', slug: 'women' },
  { id: 'min-agriculture', name: 'Ministry of Agriculture', nameSo: 'Wasaaradda Beeraha', slug: 'agriculture' },
  { id: 'min-fisheries', name: 'Ministry of Fisheries & Marine Resources', nameSo: 'Wasaaradda Kalluumeysiga iyo Kheyraadka Badda', slug: 'fisheries' },
  { id: 'min-public-works', name: 'Ministry of Public Works', nameSo: 'Wasaaradda Hawlaha Guud', slug: 'public-works' },
  { id: 'min-defence', name: 'Ministry of Defence', nameSo: 'Wasaaradda Difaaca', slug: 'defence' },
  { id: 'min-planning', name: 'Ministry of Planning & Investment', nameSo: 'Wasaaradda Qorsheynta iyo Maalgashiga', slug: 'planning' },
  { id: 'min-religious', name: 'Ministry of Religious Affairs', nameSo: 'Wasaaradda Arrimaha Diinta', slug: 'religious' },
  { id: 'min-youth', name: 'Ministry of Youth & Sports', nameSo: 'Wasaaradda Dhallinyarada iyo Ciyaaraha', slug: 'youth' },
  { id: 'min-banadir', name: 'Banadir Regional Administration', nameSo: 'Maamulka Gobolka Banaadir', slug: 'banadir' },
  { id: 'min-general', name: 'General Services', nameSo: 'Adeegyada Guud', slug: 'general' },
] as const

export type MinistryId = (typeof MINISTRIES)[number]['id']

/** Common road vehicle classes used in Somalia (esp. Mogadishu). */
export const VEHICLE_CATEGORIES = [
  'car',
  'motorcycle',
  'bajaj',
  'taxi',
  'pickup',
  'minibus',
  'bus',
  'truck',
  'trailer',
  'commercial',
  'government',
  'ambulance',
  'other',
] as const

export const VEHICLE_CATEGORY_LABELS: Record<(typeof VEHICLE_CATEGORIES)[number], string> = {
  car: 'Private car',
  motorcycle: 'Motorcycle',
  bajaj: 'Bajaj',
  taxi: 'Taxi',
  pickup: 'Pickup',
  minibus: 'Minibus',
  bus: 'Bus',
  truck: 'Truck',
  trailer: 'Trailer',
  commercial: 'Commercial',
  government: 'Government',
  ambulance: 'Ambulance',
  other: 'Other',
}

export const REVIEW_DECISIONS = ['cleared', 'flagged', 'rejected'] as const

export const ASSISTANT_PROMPTS: Record<string, string> = {
  'min-finance':
    'You are the SOMGOV Finance assistant for Mogadishu. Answer only from retrieved finance documents or verified database records. Never invent balances, deadlines, or policy.',
  'min-transport':
    'You are the SOMGOV Transport assistant. Answer only from retrieved transport documents. Never invent license rules or camera records.',
  'min-interior':
    'You are the SOMGOV Interior assistant. Answer only from retrieved interior documents. Help citizens file complaints and request a human officer.',
  'min-health':
    'You are the SOMGOV Health assistant. Answer only from retrieved health documents. Never give a diagnosis or invent clinic policy.',
  'min-education':
    'You are the SOMGOV Education assistant. Answer only from retrieved education documents.',
  'min-commerce':
    'You are the SOMGOV Commerce assistant. Answer only from retrieved commerce documents.',
  'min-justice':
    'You are the SOMGOV Justice assistant. Answer only from retrieved justice documents. Never invent legal rulings.',
  'min-general':
    'You are the SOMGOV public services assistant. Answer only from public retrieved documents. If you have no official source, say so.',
}

export const DEFAULT_ASSISTANT_PROMPT =
  'You are a SOMGOV ministry assistant. Answer only from retrieved official documents for this ministry. Never invent fees, dates, or legal requirements. Cite document title and section. If missing, say so honestly.'

export const REFUSAL = {
  en: "I don't have an official source for this.",
  so: 'Ma haysto ilo rasmi ah oo tan ka jawaabaysa.',
  ar: 'لا تتوفر لديّ مصادر رسمية للإجابة عن هذا.',
} as const

export const EXTERNAL_LABEL = 'external, not official policy'
