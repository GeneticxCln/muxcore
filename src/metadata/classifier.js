// Unified metadata classifier for Live TV channels and VOD (Movies & Series).
// Extracts canonical Country, Language, Genres/Category, Quality, normalized
// addedAt epoch, and popularity score from M3U attributes, tvg-id ccTLDs,
// provider prefixes, emoji flags, and multilingual group/category strings.

export const COUNTRY_META = {
  US: { name: 'United States', flag: '🇺🇸', lang: 'English' },
  GB: { name: 'United Kingdom', flag: '🇬🇧', lang: 'English' },
  CA: { name: 'Canada', flag: '🇨🇦', lang: 'English' },
  AU: { name: 'Australia', flag: '🇦🇺', lang: 'English' },
  NZ: { name: 'New Zealand', flag: '🇳🇿', lang: 'English' },
  IE: { name: 'Ireland', flag: '🇮🇪', lang: 'English' },
  DE: { name: 'Germany', flag: '🇩🇪', lang: 'German' },
  AT: { name: 'Austria', flag: '🇦🇹', lang: 'German' },
  CH: { name: 'Switzerland', flag: '🇨🇭', lang: 'German' },
  FR: { name: 'France', flag: '🇫🇷', lang: 'French' },
  BE: { name: 'Belgium', flag: '🇧🇪', lang: 'French' },
  ES: { name: 'Spain', flag: '🇪🇸', lang: 'Spanish' },
  MX: { name: 'Mexico', flag: '🇲🇽', lang: 'Spanish' },
  AR: { name: 'Argentina', flag: '🇦🇷', lang: 'Spanish' },
  CO: { name: 'Colombia', flag: '🇨🇴', lang: 'Spanish' },
  CL: { name: 'Chile', flag: '🇨🇱', lang: 'Spanish' },
  EC: { name: 'Ecuador', flag: '🇪🇨', lang: 'Spanish' },
  PE: { name: 'Peru', flag: '🇵🇪', lang: 'Spanish' },
  VE: { name: 'Venezuela', flag: '🇻🇪', lang: 'Spanish' },
  UY: { name: 'Uruguay', flag: '🇺🇾', lang: 'Spanish' },
  PY: { name: 'Paraguay', flag: '🇵🇾', lang: 'Spanish' },
  BO: { name: 'Bolivia', flag: '🇧🇴', lang: 'Spanish' },
  CR: { name: 'Costa Rica', flag: '🇨🇷', lang: 'Spanish' },
  DO: { name: 'Dominican Republic', flag: '🇩🇴', lang: 'Spanish' },
  GT: { name: 'Guatemala', flag: '🇬🇹', lang: 'Spanish' },
  HN: { name: 'Honduras', flag: '🇭🇳', lang: 'Spanish' },
  NI: { name: 'Nicaragua', flag: '🇳🇮', lang: 'Spanish' },
  PA: { name: 'Panama', flag: '🇵🇦', lang: 'Spanish' },
  PR: { name: 'Puerto Rico', flag: '🇵🇷', lang: 'Spanish' },
  SV: { name: 'El Salvador', flag: '🇸🇻', lang: 'Spanish' },
  CU: { name: 'Cuba', flag: '🇨🇺', lang: 'Spanish' },
  IT: { name: 'Italy', flag: '🇮🇹', lang: 'Italian' },
  PT: { name: 'Portugal', flag: '🇵🇹', lang: 'Portuguese' },
  BR: { name: 'Brazil', flag: '🇧🇷', lang: 'Portuguese' },
  RO: { name: 'Romania', flag: '🇷🇴', lang: 'Romanian' },
  MD: { name: 'Moldova', flag: '🇲🇩', lang: 'Romanian' },
  HR: { name: 'Croatia', flag: '🇭🇷', lang: 'Croatian' },
  RS: { name: 'Serbia', flag: '🇷🇸', lang: 'Serbian' },
  BA: { name: 'Bosnia & Herzegovina', flag: '🇧🇦', lang: 'Bosnian' },
  SI: { name: 'Slovenia', flag: '🇸🇮', lang: 'Slovenian' },
  ME: { name: 'Montenegro', flag: '🇲🇪', lang: 'Serbian' },
  MK: { name: 'North Macedonia', flag: '🇲🇰', lang: 'Macedonian' },
  AL: { name: 'Albania', flag: '🇦🇱', lang: 'Albanian' },
  BG: { name: 'Bulgaria', flag: '🇧🇬', lang: 'Bulgarian' },
  GR: { name: 'Greece', flag: '🇬🇷', lang: 'Greek' },
  CY: { name: 'Cyprus', flag: '🇨🇾', lang: 'Greek' },
  TR: { name: 'Turkey', flag: '🇹🇷', lang: 'Turkish' },
  NL: { name: 'Netherlands', flag: '🇳🇱', lang: 'Dutch' },
  SE: { name: 'Sweden', flag: '🇸🇪', lang: 'Swedish' },
  NO: { name: 'Norway', flag: '🇳🇴', lang: 'Norwegian' },
  DK: { name: 'Denmark', flag: '🇩🇰', lang: 'Danish' },
  FI: { name: 'Finland', flag: '🇫🇮', lang: 'Finnish' },
  IS: { name: 'Iceland', flag: '🇮🇸', lang: 'Icelandic' },
  PL: { name: 'Poland', flag: '🇵🇱', lang: 'Polish' },
  CZ: { name: 'Czechia', flag: '🇨🇿', lang: 'Czech' },
  SK: { name: 'Slovakia', flag: '🇸🇰', lang: 'Slovak' },
  HU: { name: 'Hungary', flag: '🇭🇺', lang: 'Hungarian' },
  UA: { name: 'Ukraine', flag: '🇺🇦', lang: 'Ukrainian' },
  RU: { name: 'Russia', flag: '🇷🇺', lang: 'Russian' },
  BY: { name: 'Belarus', flag: '🇧🇾', lang: 'Russian' },
  LT: { name: 'Lithuania', flag: '🇱🇹', lang: 'Lithuanian' },
  LV: { name: 'Latvia', flag: '🇱🇻', lang: 'Latvian' },
  EE: { name: 'Estonia', flag: '🇪🇪', lang: 'Estonian' },
  EG: { name: 'Egypt', flag: '🇪🇬', lang: 'Arabic' },
  SY: { name: 'Syria', flag: '🇸🇾', lang: 'Arabic' },
  KW: { name: 'Kuwait', flag: '🇰🇼', lang: 'Arabic' },
  SA: { name: 'Saudi Arabia', flag: '🇸🇦', lang: 'Arabic' },
  AE: { name: 'UAE', flag: '🇦🇪', lang: 'Arabic' },
  QA: { name: 'Qatar', flag: '🇶🇦', lang: 'Arabic' },
  LB: { name: 'Lebanon', flag: '🇱🇧', lang: 'Arabic' },
  JO: { name: 'Jordan', flag: '🇯🇴', lang: 'Arabic' },
  IQ: { name: 'Iraq', flag: '🇮🇶', lang: 'Arabic' },
  MA: { name: 'Morocco', flag: '🇲🇦', lang: 'Arabic' },
  TN: { name: 'Tunisia', flag: '🇹🇳', lang: 'Arabic' },
  DZ: { name: 'Algeria', flag: '🇩🇿', lang: 'Arabic' },
  LY: { name: 'Libya', flag: '🇱🇾', lang: 'Arabic' },
  PS: { name: 'Palestine', flag: '🇵🇸', lang: 'Arabic' },
  BH: { name: 'Bahrain', flag: '🇧🇭', lang: 'Arabic' },
  OM: { name: 'Oman', flag: '🇴🇲', lang: 'Arabic' },
  YE: { name: 'Yemen', flag: '🇾🇪', lang: 'Arabic' },
  IL: { name: 'Israel', flag: '🇮🇱', lang: 'Hebrew' },
  IR: { name: 'Iran', flag: '🇮🇷', lang: 'Persian' },
  IN: { name: 'India', flag: '🇮🇳', lang: 'Hindi' },
  PK: { name: 'Pakistan', flag: '🇵🇰', lang: 'Urdu' },
  BD: { name: 'Bangladesh', flag: '🇧🇩', lang: 'Bengali' },
  JP: { name: 'Japan', flag: '🇯🇵', lang: 'Japanese' },
  KR: { name: 'South Korea', flag: '🇰🇷', lang: 'Korean' },
  CN: { name: 'China', flag: '🇨🇳', lang: 'Chinese' },
  TW: { name: 'Taiwan', flag: '🇹🇼', lang: 'Chinese' },
  HK: { name: 'Hong Kong', flag: '🇭🇰', lang: 'Chinese' },
  TH: { name: 'Thailand', flag: '🇹🇭', lang: 'Thai' },
  VN: { name: 'Vietnam', flag: '🇻🇳', lang: 'Vietnamese' },
  ID: { name: 'Indonesia', flag: '🇮🇩', lang: 'Indonesian' },
  PH: { name: 'Philippines', flag: '🇵🇭', lang: 'Filipino' },
  MY: { name: 'Malaysia', flag: '🇲🇾', lang: 'Malay' },
  SG: { name: 'Singapore', flag: '🇸🇬', lang: 'English' },
  ZA: { name: 'South Africa', flag: '🇿🇦', lang: 'English' },
  NG: { name: 'Nigeria', flag: '🇳🇬', lang: 'English' },
  KE: { name: 'Kenya', flag: '🇰🇪', lang: 'English' },
  GH: { name: 'Ghana', flag: '🇬🇭', lang: 'English' },
  AM: { name: 'Armenia', flag: '🇦🇲', lang: 'Armenian' },
  AZ: { name: 'Azerbaijan', flag: '🇦🇿', lang: 'Azerbaijani' },
  GE: { name: 'Georgia', flag: '🇬🇪', lang: 'Georgian' },
  KZ: { name: 'Kazakhstan', flag: '🇰🇿', lang: 'Kazakh' }
};

const COUNTRY_CODE_ALIASES = {
  UK: 'GB',
  USA: 'US',
  ENG: 'GB',
  GER: 'DE',
  DEU: 'DE',
  ESP: 'ES',
  FRA: 'FR',
  ITA: 'IT',
  POR: 'PT',
  BRA: 'BR',
  MEX: 'MX',
  ARG: 'AR',
  COL: 'CO',
  CHL: 'CL',
  ECU: 'EC',
  PER: 'PE',
  VEN: 'VE',
  ROU: 'RO',
  ROM: 'RO',
  HRV: 'HR',
  CRO: 'HR',
  SRB: 'RS',
  SER: 'RS',
  BIH: 'BA',
  BOS: 'BA',
  SVN: 'SI',
  SLO: 'SI',
  BGR: 'BG',
  BUL: 'BG',
  GRE: 'GR',
  TUR: 'TR',
  NLD: 'NL',
  HOL: 'NL',
  SWE: 'SE',
  NOR: 'NO',
  DNK: 'DK',
  DEN: 'DK',
  FIN: 'FI',
  POL: 'PL',
  CZE: 'CZ',
  SVK: 'SK',
  HUN: 'HU',
  UKR: 'UA',
  RUS: 'RU',
  IND: 'IN',
  PAK: 'PK',
  JPN: 'JP',
  KOR: 'KR',
  CHN: 'CN',
  CAN: 'CA',
  AUS: 'AU',
  EGY: 'EG',
  SYR: 'SY',
  KWT: 'KW',
  KSA: 'SA',
  UAE: 'AE'
};

// Explicit country name / keyword rules (checked BEFORE ambiguous 2-letter prefixes
// so e.g. "|GR| GERMAN MOVIES" resolves cleanly to DE / German, not GR / Greek).
const COUNTRY_KEYWORD_RULES = [
  [/\b(?:united\s+states|u\.s\.a\.?|american)\b/i, 'US'],
  [/\b(?:united\s+kingdom|british|england|scotland)\b/i, 'GB'],
  [/\b(?:canada|canadian)\b/i, 'CA'],
  [/\b(?:australia|australian)\b/i, 'AU'],
  [/\b(?:new\s+zealand)\b/i, 'NZ'],
  [/\b(?:ireland|irish)\b/i, 'IE'],
  [/\b(?:germany|german|deutschland|deutsch|njemacki|njema[cč]ki|nemacki)\b/i, 'DE'],
  [/\b(?:austria|österreich|osterreich)\b/i, 'AT'],
  [/\b(?:switzerland|schweiz|suisse)\b/i, 'CH'],
  [/\b(?:france|french|français|francais|francia)\b/i, 'FR'],
  [/\b(?:belgium|belgique|belgie)\b/i, 'BE'],
  [/\b(?:spain|españa|espana)\b/i, 'ES'],
  [/\b(?:mexico|méxico|mexican)\b/i, 'MX'],
  [/\b(?:argentina|argentino)\b/i, 'AR'],
  [/\b(?:colombia|colombian)\b/i, 'CO'],
  [/\b(?:chile|chileno)\b/i, 'CL'],
  [/\b(?:ecuador)\b/i, 'EC'],
  [/\b(?:peru|perú)\b/i, 'PE'],
  [/\b(?:venezuela)\b/i, 'VE'],
  [/\b(?:uruguay)\b/i, 'UY'],
  [/\b(?:paraguay)\b/i, 'PY'],
  [/\b(?:bolivia)\b/i, 'BO'],
  [/\b(?:costa\s+rica)\b/i, 'CR'],
  [/\b(?:dominicana|dominican)\b/i, 'DO'],
  [/\b(?:guatemala)\b/i, 'GT'],
  [/\b(?:honduras)\b/i, 'HN'],
  [/\b(?:panama|panamá)\b/i, 'PA'],
  [/\b(?:puerto\s+rico)\b/i, 'PR'],
  [/\b(?:el\s+salvador)\b/i, 'SV'],
  [/\b(?:cuba)\b/i, 'CU'],
  [/\b(?:italy|italia|italian|italiano)\b/i, 'IT'],
  [/\b(?:portugal|portuguese|português)\b/i, 'PT'],
  [/\b(?:brazil|brasil|brasileir)\b/i, 'BR'],
  [/\b(?:romania|românia|romanian|romanesc)\b/i, 'RO'],
  [/\b(?:moldova)\b/i, 'MD'],
  [/\b(?:croatia|hrvatska|croatian|hrvatski)\b/i, 'HR'],
  [/\b(?:serbia|srbija|serbian|srpski)\b/i, 'RS'],
  [/\b(?:bosnia|bosna|hercegovina)\b/i, 'BA'],
  [/\b(?:slovenia|slovenija)\b/i, 'SI'],
  [/\b(?:montenegro|crna\s+gora)\b/i, 'ME'],
  [/\b(?:macedonia|makedonija)\b/i, 'MK'],
  [/\b(?:albania|shqip|shqiptar)\b/i, 'AL'],
  [/\b(?:bulgaria|bulgarian|bălgar)\b/i, 'BG'],
  [/\b(?:greece|greek|hellas|ellada)\b/i, 'GR'],
  [/\b(?:turkey|turkish|türkiye|turkiye|türk|turkce|ulusal)\b/i, 'TR'],
  [/\b(?:netherlands|holland|dutch|nederland)\b/i, 'NL'],
  [/\b(?:sweden|swedish|sverige)\b/i, 'SE'],
  [/\b(?:norway|norwegian|norge)\b/i, 'NO'],
  [/\b(?:denmark|danish|danmark)\b/i, 'DK'],
  [/\b(?:finland|finnish|suomi)\b/i, 'FI'],
  [/\b(?:poland|polish|polska|polski)\b/i, 'PL'],
  [/\b(?:czech|czechia|česko|cesko)\b/i, 'CZ'],
  [/\b(?:slovakia|slovensko)\b/i, 'SK'],
  [/\b(?:hungary|hungarian|magyar)\b/i, 'HU'],
  [/\b(?:ukraine|ukrainian|україн)\b/i, 'UA'],
  [/\b(?:russia|russian|россия)\b/i, 'RU'],
  [/\b(?:egypt|egyptian|مصرية|مصر)\b/i, 'EG'],
  [/\b(?:syria|syrian|سورية|سوريا)\b/i, 'SY'],
  [/\b(?:kuwait|kuwaiti|الكويتية|الكويت)\b/i, 'KW'],
  [/\b(?:saudi|السعودية)\b/i, 'SA'],
  [/\b(?:emirates|dubai|الامارات|الإمارات)\b/i, 'AE'],
  [/\b(?:lebanon|lebanese|لبنانية|لبنان)\b/i, 'LB'],
  [/\b(?:morocco|moroccan|مغربية|المغرب)\b/i, 'MA'],
  [/\b(?:tunisia|تونسية|تونس)\b/i, 'TN'],
  [/\b(?:algeria|جزائرية|الجزائر)\b/i, 'DZ'],
  [/\b(?:iraq|iraqi|عراقية|العراق)\b/i, 'IQ'],
  [/\b(?:jordan|أردنية)\b/i, 'JO'],
  [/\b(?:israel|israeli)\b/i, 'IL'],
  [/\b(?:iran|iranian|persian|farsi)\b/i, 'IR'],
  [/\b(?:india|indian|bollywood|هندية)\b/i, 'IN'],
  [/\b(?:pakistan|pakistani)\b/i, 'PK'],
  [/\b(?:japan|japanese)\b/i, 'JP'],
  [/\b(?:korea|korean|k-drama|kdrama)\b/i, 'KR'],
  [/\b(?:china|chinese)\b/i, 'CN'],
  [/\b(?:taiwan)\b/i, 'TW'],
  [/\b(?:hong\s+kong)\b/i, 'HK'],
  [/\b(?:thailand|thai)\b/i, 'TH'],
  [/\b(?:vietnam|vietnamese)\b/i, 'VN'],
  [/\b(?:indonesia|indonesian)\b/i, 'ID'],
  [/\b(?:philippines|filipino|tagalog)\b/i, 'PH'],
  [/\b(?:malaysia|malay)\b/i, 'MY'],
  [/\b(?:south\s+africa)\b/i, 'ZA'],
  [/\b(?:nigeria|nigerian)\b/i, 'NG'],
  [/\b(?:armenia|armenian)\b/i, 'AM'],
  [/\b(?:azerbaijan)\b/i, 'AZ'],
  [/\b(?:georgia)\b/i, 'GE']
];

const LANGUAGE_CANONICAL = {
  en: 'English',
  eng: 'English',
  english: 'English',
  es: 'Spanish',
  esp: 'Spanish',
  spa: 'Spanish',
  spanish: 'Spanish',
  espanol: 'Spanish',
  español: 'Spanish',
  castellano: 'Spanish',
  latino: 'Spanish',
  fr: 'French',
  fra: 'French',
  fre: 'French',
  french: 'French',
  francais: 'French',
  français: 'French',
  de: 'German',
  deu: 'German',
  ger: 'German',
  german: 'German',
  deutsch: 'German',
  it: 'Italian',
  ita: 'Italian',
  italian: 'Italian',
  italiano: 'Italian',
  pt: 'Portuguese',
  por: 'Portuguese',
  portuguese: 'Portuguese',
  portugues: 'Portuguese',
  ro: 'Romanian',
  ron: 'Romanian',
  rum: 'Romanian',
  romanian: 'Romanian',
  tr: 'Turkish',
  tur: 'Turkish',
  turkish: 'Turkish',
  turkce: 'Turkish',
  ar: 'Arabic',
  ara: 'Arabic',
  arabic: 'Arabic',
  hr: 'Croatian',
  hrv: 'Croatian',
  croatian: 'Croatian',
  sr: 'Serbian',
  srp: 'Serbian',
  serbian: 'Serbian',
  bs: 'Bosnian',
  bosnian: 'Bosnian',
  sl: 'Slovenian',
  slovenian: 'Slovenian',
  bg: 'Bulgarian',
  bulgarian: 'Bulgarian',
  el: 'Greek',
  gre: 'Greek',
  ell: 'Greek',
  greek: 'Greek',
  nl: 'Dutch',
  nld: 'Dutch',
  dut: 'Dutch',
  dutch: 'Dutch',
  sv: 'Swedish',
  swe: 'Swedish',
  swedish: 'Swedish',
  no: 'Norwegian',
  nor: 'Norwegian',
  norwegian: 'Norwegian',
  da: 'Danish',
  dan: 'Danish',
  danish: 'Danish',
  fi: 'Finnish',
  fin: 'Finnish',
  finnish: 'Finnish',
  pl: 'Polish',
  pol: 'Polish',
  polish: 'Polish',
  cs: 'Czech',
  ces: 'Czech',
  cze: 'Czech',
  czech: 'Czech',
  sk: 'Slovak',
  slovak: 'Slovak',
  hu: 'Hungarian',
  hun: 'Hungarian',
  hungarian: 'Hungarian',
  uk: 'Ukrainian',
  ukr: 'Ukrainian',
  ukrainian: 'Ukrainian',
  ru: 'Russian',
  rus: 'Russian',
  russian: 'Russian',
  hi: 'Hindi',
  hin: 'Hindi',
  hindi: 'Hindi',
  ur: 'Urdu',
  urdu: 'Urdu',
  ja: 'Japanese',
  jpn: 'Japanese',
  japanese: 'Japanese',
  ko: 'Korean',
  kor: 'Korean',
  korean: 'Korean',
  zh: 'Chinese',
  zho: 'Chinese',
  chi: 'Chinese',
  chinese: 'Chinese',
  mandarin: 'Chinese',
  he: 'Hebrew',
  hebrew: 'Hebrew',
  fa: 'Persian',
  persian: 'Persian',
  farsi: 'Persian',
  sq: 'Albanian',
  albanian: 'Albanian',
  multi: 'Multi-Language',
  multilanguage: 'Multi-Language'
};

// Explicit language keyword rules for VOD/Live titles & groups
const LANGUAGE_KEYWORD_RULES = [
  [/\|MULTI\||\b(?:multi[\s-]?sub|multi[\s-]?audio|multi[\s-]?lang|بعدة لغات)\b/i, 'Multi-Language'],
  [/\|EN\||\b(?:english|eng\b|اجنبي|اجنبية)\b/i, 'English'],
  [/\b(?:spanish|español|espanol|castellano|latino|peliculas|películas|estrenos|teleseries|comedia|accion|acción|terror|ciencia\s+ficci[oó]n|romanticas|románticas|documentales|calidad\s+baja|eventos\s+del\s+dia|deportes)\b/i, 'Spanish'],
  [/\|FR\||\b(?:french|français|francais|vostfr|vf\b)\b/i, 'French'],
  [/\b(?:german|deutsch|njemacki|njema[cč]ki|nemacki)\b/i, 'German'],
  [/\|TR\||\b(?:turkish|türkçe|turkce|تركي|ulusal)\b/i, 'Turkish'],
  [/\|AR\||\b(?:arabic|عربية|عربي|مصري|مصرية|سورية|الكويتية|رمضان)\b/i, 'Arabic'],
  [/\b(?:domaci|doma[cć]i|domace|doma[cć]e|strani\s+filmovi|strane\s+serije|crtani|ex[\s-]?yu|hrvatski|hrvatska)\b/i, 'Croatian'],
  [/\b(?:srbija|srpski)\b/i, 'Serbian'],
  [/\b(?:romanian|română|romana|romanesc)\b/i, 'Romanian'],
  [/\b(?:italian|italiano|italia)\b/i, 'Italian'],
  [/\b(?:portuguese|português|dublado|legendado|brasil)\b/i, 'Portuguese'],
  [/\b(?:hindi|bollywood|indian|هندية)\b/i, 'Hindi'],
  [/\b(?:polish|polski|lektor)\b/i, 'Polish'],
  [/\b(?:dutch|nederlands)\b/i, 'Dutch'],
  [/\b(?:russian|русский)\b/i, 'Russian'],
  [/\b(?:ukrainian|україн)\b/i, 'Ukrainian'],
  [/\b(?:swedish|svenska)\b/i, 'Swedish'],
  [/\b(?:greek|ελλην)\b/i, 'Greek'],
  [/\b(?:korean|kdrama|k-drama)\b/i, 'Korean'],
  [/\b(?:japanese)\b/i, 'Japanese'],
  [/\b(?:chinese|mandarin|cantonese)\b/i, 'Chinese'],
  [/\b(?:albanian|shqip)\b/i, 'Albanian'],
  [/\b(?:hungarian|magyar)\b/i, 'Hungarian'],
  [/\b(?:czech|česky|cesky)\b/i, 'Czech'],
  [/\b(?:bulgarian|българ)\b/i, 'Bulgarian']
];

// Canonical Live TV genre rules (ordered by specificity)
const LIVE_GENRE_RULES = [
  [/\b(?:sport|sports|deportes|deporte|futbol|fútbol|football|soccer|nba|nfl|nhl|mlb|ufc|f1|formula\s*1|tennis|golf|espn|bein|dazn|sky\s+sports|fox\s+sports|eurosport|wwe|wrestling|boxing|ppv|eventos\s+del\s+dia|racing|cricket|rugby)\b/i, 'Sports'],
  [/\b(?:news|noticias|actualit[eé]|nachrichten|haber|akhbar|cnn|bbc\s+news|al\s+jazeera|euronews|msnbc|cnbc|bloomberg|sky\s+news|info\b)\b/i, 'News'],
  [/\b(?:kids|children|infantil|niños|ninos|crtani|cartoon|disney\s+junior|nickelodeon|nick\s+jr|boomerang|baby\s*tv|cbbc|cbeebies|jeunesse|kinder)\b/i, 'Kids'],
  [/\b(?:animation|anime|animacion|animación)\b/i, 'Animation'],
  [/\b(?:movie|movies|cinema|cine|film|filmovi|peliculas|películas|hbo|cinemax|showtime|starz|tcm|estrenos)\b/i, 'Movies'],
  [/\b(?:series|teleseries|novelas|doramas|drama|sitcom)\b/i, 'Series'],
  [/\b(?:documentary|documentaries|documentales|docu|discovery|nat\s*geo|national\s+geographic|history|animal\s+planet|science|nature|planete)\b/i, 'Documentary'],
  [/\b(?:music|música|musica|mtv|vh1|mezzo|concert|karaoke|hits|vevo|trace|mcm)\b/i, 'Music'],
  [/\b(?:radio|radios|fm\b)\b/i, 'Radio'],
  [/\b(?:comedy|comedia|humor)\b/i, 'Comedy'],
  [/\b(?:religious|religion|religioso|church|gospel|islam|quran|christian|catholic|ewtn|tbn)\b/i, 'Religious'],
  [/\b(?:legislative|parliament|c-span|senate|gov|government)\b/i, 'Legislative'],
  [/\b(?:education|educational|edu|university|learning)\b/i, 'Education'],
  [/\b(?:business|finance|financial|economy|market)\b/i, 'Business'],
  [/\b(?:culture|cultural|arte|arts)\b/i, 'Culture'],
  [/\b(?:lifestyle|cooking|food|kitchen|home|garden|fashion|hgtv|tlc)\b/i, 'Lifestyle'],
  [/\b(?:travel|tourism|viajes)\b/i, 'Travel'],
  [/\b(?:outdoor|hunting|fishing)\b/i, 'Outdoor'],
  [/\b(?:shop|shopping|qvc|hsn|televenta)\b/i, 'Shop'],
  [/\b(?:classic|retro|vintage)\b/i, 'Classic'],
  [/\b(?:entertainment|entretenimiento|variety|ulusal|divertissement)\b/i, 'Entertainment'],
  [/\b(?:adult|xxx|18\+|nsfw|erotic|porn)\b/i, 'Adult']
];

// Canonical VOD genre rules (multi-match enabled)
const VOD_GENRE_RULES = [
  [/\b(?:action|accion|acción|aksiyon|akcija|اكشن|أكشن)\b/i, 'Action'],
  [/\b(?:adventure|aventura|aventuras|abenteuer|مغامرة|مغامرات)\b/i, 'Adventure'],
  [/\b(?:anime|animes|انمي|أنمي)\b/i, 'Anime'],
  [/\b(?:animation|animacion|animación|animated|crtani|cartoon|رسوم متحركة|انيميشن)\b/i, 'Animation'],
  [/\b(?:kids|children|infantil|niños|ninos|أطفال|اطفال)\b/i, 'Kids'],
  [/\b(?:comedy|comedia|komedija|komödie|komedi|كوميدي|كوميديا)\b/i, 'Comedy'],
  [/\b(?:crime|crimen|krimi|kriminal|جريمة)\b/i, 'Crime'],
  [/\b(?:documentary|documentaries|documentales|dokumentar|وثائقي)\b/i, 'Documentary'],
  [/\b(?:drama|dramas|dorama|doramas|telenovela|teleseries|دراما)\b/i, 'Drama'],
  [/\b(?:family|familia|familiar|familien|عائلي)\b/i, 'Family'],
  [/\b(?:fantasy|fantasia|fantasía|fantastika|فانتازيا|خيال)\b/i, 'Fantasy'],
  [/\b(?:horror|terror|horor|رعب)\b/i, 'Horror'],
  [/\b(?:mystery|misterio|غموض)\b/i, 'Mystery'],
  [/\b(?:romance|romantic|romanticas|románticas|romansa|رومانسي)\b/i, 'Romance'],
  [/\b(?:sci[\s-]?fi|science\s+fiction|ciencia\s+ficci[oó]n|خيال علمي)\b/i, 'Sci-Fi'],
  [/\b(?:thriller|thriler|suspense|suspenso|اثارة|إثارة)\b/i, 'Thriller'],
  [/\b(?:war|guerra|bélico|belico|ratni|حرب)\b/i, 'War'],
  [/\b(?:western|vaqueros)\b/i, 'Western'],
  [/\b(?:history|historical|historia|histórico|تاريخي)\b/i, 'History'],
  [/\b(?:biography|biographical|biografía|biopic|سيرة)\b/i, 'Biography'],
  [/\b(?:music|musical|concert|karaoke|موسيقى)\b/i, 'Music'],
  [/\b(?:sport|sports|deportes|wwe|wrestling|ufc|boxing|مصارعة|رياضة)\b/i, 'Sports'],
  [/\b(?:reality|talk[\s-]?show|game[\s-]?show)\b/i, 'Reality'],
  [/\b(?:stand[\s-]?up)\b/i, 'Stand-Up'],
  [/\b(?:classic|retro|clásicos|clasicos)\b/i, 'Classic']
];

/**
 * Decode regional-indicator emoji flag (e.g. 🇲🇽 -> 'MX') if present.
 */
export function extractFlagEmojiCountry(text) {
  if (!text) return null;
  const s = String(text);
  // Regional Indicator Symbols range: U+1F1E6 ('A') to U+1F1FF ('Z')
  const chars = Array.from(s);
  for (let i = 0; i < chars.length - 1; i++) {
    const c1 = chars[i].codePointAt(0);
    const c2 = chars[i + 1].codePointAt(0);
    if (c1 >= 0x1f1e6 && c1 <= 0x1f1ff && c2 >= 0x1f1e6 && c2 <= 0x1f1ff) {
      const code = String.fromCharCode(65 + (c1 - 0x1f1e6), 65 + (c2 - 0x1f1e6));
      if (COUNTRY_META[code]) return code;
    }
  }
  return null;
}

/**
 * Normalize a raw country code or name into canonical ISO-2 code (or null).
 */
export function normalizeCountryCode(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (COUNTRY_META[upper]) return upper;
  if (COUNTRY_CODE_ALIASES[upper]) return COUNTRY_CODE_ALIASES[upper];
  for (const [re, code] of COUNTRY_KEYWORD_RULES) {
    if (re.test(trimmed)) return code;
  }
  return null;
}

/**
 * Extract ccTLD country code from iptv-org / XMLTV tvg-id (e.g., "00sReplay.us@SD", "mega.cl").
 */
export function extractTvgIdCountry(tvgId) {
  if (!tvgId) return null;
  const base = String(tvgId).trim().split('@')[0];
  const m = base.match(/\.([a-z]{2})$/i);
  if (!m) return null;
  const code = m[1].toUpperCase();
  // Exclude non-country generic TLDs occasionally used in tvg-id
  if (code === 'TV' || code === 'IO' || code === 'FM' || code === 'HD' || code === 'SD') return null;
  return normalizeCountryCode(code);
}

/**
 * Extract country code from leading or bracketed prefix tokens like:
 * "US | ESPN", "UK: BBC One", "|FR| FRANCE ACTION", "[RO] Pro TV", "ES - La 1"
 */
function extractPrefixCountry(text) {
  if (!text) return null;
  const s = String(text).trim();
  // Bracketed or pipe-wrapped tag anywhere near the start: "|FR|", "[DE]", "(IT)"
  const wrapped = s.match(/^[^A-Za-z0-9]{0,4}[|[(]([A-Z]{2,3})[|\])]/i);
  if (wrapped) {
    const token = wrapped[1].toUpperCase();
    // Skip pure language/region markers that aren't a single country
    if (token !== 'EN' && token !== 'AR' && token !== 'AS' && token !== 'EU' && token !== 'HD' && token !== 'SD' && token !== '4K' && token !== 'TV') {
      const code = normalizeCountryCode(token);
      if (code) return code;
    }
  }
  // Leading "CC |", "CC:", "CC -"
  const lead = s.match(/^[^A-Za-z0-9]{0,4}([A-Z]{2,3})\s*(?:\||:|-(?=\s))/i);
  if (lead) {
    const token = lead[1].toUpperCase();
    if (token !== 'EN' && token !== 'AR' && token !== 'AS' && token !== 'EU' && token !== 'HD' && token !== 'SD' && token !== '4K' && token !== 'TV' && token !== 'VIP' && token !== 'VOD' && token !== 'PPV') {
      const code = normalizeCountryCode(token);
      if (code) return code;
    }
  }
  return null;
}

/**
 * Normalize a raw language token or name into canonical English display name.
 */
export function normalizeLanguageName(raw) {
  if (!raw) return null;
  const first = String(raw).split(/[,;/|]/)[0].trim().toLowerCase();
  if (!first) return null;
  if (LANGUAGE_CANONICAL[first]) return LANGUAGE_CANONICAL[first];
  for (const [re, lang] of LANGUAGE_KEYWORD_RULES) {
    if (re.test(raw)) return lang;
  }
  return null;
}

/**
 * Extract canonical quality tier ('4K' | '1080p' | '720p' | 'SD' | null)
 * from verified resolution (e.g. "1920x1080") and/or title/group text.
 */
export function extractQuality({ resolution = null, name = '', group = '' } = {}) {
  if (resolution) {
    const m = String(resolution).match(/(\d{3,4})x(\d{3,4})/i);
    if (m) {
      const h = Number.parseInt(m[2], 10);
      if (h >= 2000) return '4K';
      if (h >= 1000) return '1080p';
      if (h >= 680) return '720p';
      if (h > 0) return 'SD';
    }
  }
  const combined = `${group || ''} ${name || ''}`;
  if (/\b(?:8k|4k|uhd|2160p?)\b/i.test(combined)) return '4K';
  if (/\b(?:1080p?|fhd|full\s*hd)\b/i.test(combined)) return '1080p';
  if (/\b(?:720p?|hd)\b/i.test(combined) && !/\b(?:uhd|fhd|sd)\b/i.test(combined)) return '720p';
  if (/\b(?:480p?|576p?|360p?|sd|calidad\s+baja|cam|ts)\b/i.test(combined)) return 'SD';
  return null;
}

/**
 * Normalize various `added` / `last_modified` / `releaseDate` representations
 * into integer Unix epoch seconds (or null if invalid/missing).
 */
export function parseAddedEpoch(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  const s = String(raw).trim();
  if (!s || s === '0') return null;
  if (/^\d{9,13}$/.test(s)) {
    const n = Number.parseInt(s, 10);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n > 1e12 ? Math.floor(n / 1000) : n;
  }
  const parsedMs = Date.parse(s);
  if (Number.isFinite(parsedMs) && parsedMs > 0) {
    return Math.floor(parsedMs / 1000);
  }
  return null;
}

/**
 * Extract release year (1920..currentYear+2) from explicit year, name, or group.
 */
export function extractYear({ year = null, name = '', group = '' } = {}) {
  const maxYear = new Date().getFullYear() + 2;
  const check = (val) => {
    const n = Number.parseInt(String(val || ''), 10);
    return Number.isFinite(n) && n >= 1920 && n <= maxYear ? n : null;
  };
  const explicit = check(year);
  if (explicit) return explicit;

  // Prefer parenthesized/bracketed year in title: "Movie (2024)"
  const titleParen = String(name || '').match(/[([]((?:19|20)\d{2})[\])]/);
  if (titleParen) {
    const y = check(titleParen[1]);
    if (y) return y;
  }
  // Standalone year at end of title
  const titleEnd = String(name || '').match(/(?:^|\s|[-_])((?:19|20)\d{2})\s*$/);
  if (titleEnd) {
    const y = check(titleEnd[1]);
    if (y) return y;
  }
  // Single specific year in group name (avoid ranges like "2000 - 2009" or "2021 - 2026")
  const grp = String(group || '');
  if (!/(?:19|20)\d{2}\s*[-–]\s*(?:19|20)\d{2}/.test(grp)) {
    const grpMatch = grp.match(/\b((?:19|20)\d{2})\b/);
    if (grpMatch) {
      const y = check(grpMatch[1]);
      if (y) return y;
    }
  }
  return null;
}

/**
 * Detect Country ISO-2 code from explicit attribute, tvg-id, emoji flag,
 * keyword match, or prefix token.
 */
export function detectCountry({ rawCountry = null, tvgId = null, group = '', name = '' } = {}) {
  // 1. Explicit tvg-country attribute
  if (rawCountry) {
    const first = String(rawCountry).split(/[,;/]/)[0].trim();
    const code = normalizeCountryCode(first);
    if (code) return code;
  }

  // 2. iptv-org / XMLTV tvg-id ccTLD (e.g. "00sReplay.us@SD", "mega.cl")
  const tvgCode = extractTvgIdCountry(tvgId);
  if (tvgCode) return tvgCode;

  // 3. Regional indicator flag emoji in group or name
  const flagCode = extractFlagEmojiCountry(group) || extractFlagEmojiCountry(name);
  if (flagCode) return flagCode;

  // 4. Explicit country keyword in group (checked BEFORE 2-letter prefix so "|GR| GERMAN MOVIES" -> DE)
  if (group) {
    for (const [re, code] of COUNTRY_KEYWORD_RULES) {
      if (re.test(group)) return code;
    }
  }

  // 5. Prefix token in group or name ("US |", "UK:", "|FR|", "TR:")
  const prefixCode = extractPrefixCountry(group) || extractPrefixCountry(name);
  if (prefixCode) return prefixCode;

  // 6. Explicit country keyword in channel/title name (strict word boundary)
  if (name) {
    for (const [re, code] of COUNTRY_KEYWORD_RULES) {
      if (re.test(name)) return code;
    }
  }

  return null;
}

/**
 * Detect canonical Language name from explicit attribute, text signals, or country fallback.
 */
export function detectLanguage({ rawLanguage = null, group = '', name = '', country = null } = {}) {
  // 1. Explicit tvg-language attribute
  if (rawLanguage) {
    const norm = normalizeLanguageName(rawLanguage);
    if (norm) return norm;
  }

  // 2. Explicit language markers in group first (stronger than title)
  if (group) {
    for (const [re, lang] of LANGUAGE_KEYWORD_RULES) {
      if (re.test(group)) return lang;
    }
  }

  // 3. Explicit language markers in title/name
  if (name) {
    for (const [re, lang] of LANGUAGE_KEYWORD_RULES) {
      if (re.test(name)) return lang;
    }
  }

  // 4. Infer from Country when known
  if (country && COUNTRY_META[country]?.lang) {
    return COUNTRY_META[country].lang;
  }

  return null;
}

/**
 * Classify a Live TV channel into canonical { country, language, category }.
 */
export function classifyLiveChannel({
  name = '',
  group = '',
  tvgId = null,
  rawCountry = null,
  rawLanguage = null
} = {}) {
  const country = detectCountry({ rawCountry, tvgId, group, name });
  const language = detectLanguage({ rawLanguage, group, name, country });

  let category = 'General';
  // Prefer group tokens first (including semicolon-delimited iptv-org groups like "Animation;Kids")
  const grpText = String(group || '').replace(/;/g, ' ');
  let matched = false;
  if (grpText && grpText.toLowerCase() !== 'undefined' && grpText.toLowerCase() !== 'general') {
    for (const [re, cat] of LIVE_GENRE_RULES) {
      if (re.test(grpText)) {
        category = cat;
        matched = true;
        break;
      }
    }
  }
  if (!matched && name) {
    for (const [re, cat] of LIVE_GENRE_RULES) {
      if (re.test(name)) {
        category = cat;
        break;
      }
    }
  }

  return {
    country,
    language,
    category
  };
}

/**
 * Classify a VOD item (movie or series) into canonical facets & popularity metrics.
 */
export function classifyVodItem({
  name = '',
  group = '',
  rawGenre = '',
  year = null,
  rating = null,
  added = null,
  mirrorCount = 1,
  nowSec = Math.floor(Date.now() / 1000)
} = {}) {
  const country = detectCountry({ group, name });
  const language = detectLanguage({ group, name, country });
  const quality = extractQuality({ name, group });
  const resolvedYear = extractYear({ year, name, group });
  const addedAt = parseAddedEpoch(added);

  // Extract all matching canonical genres from rawGenre (highest signal) + group
  const genres = [];
  const seen = new Set();
  const addGenre = (g) => {
    if (g && !seen.has(g)) {
      seen.add(g);
      genres.push(g);
    }
  };

  if (rawGenre) {
    for (const part of String(rawGenre).split(/[,/|;&]+/)) {
      const p = part.trim();
      if (!p) continue;
      for (const [re, canon] of VOD_GENRE_RULES) {
        if (re.test(p)) addGenre(canon);
      }
    }
  }
  if (group) {
    for (const [re, canon] of VOD_GENRE_RULES) {
      if (re.test(group)) addGenre(canon);
    }
  }
  if (genres.length === 0) {
    genres.push('General');
  }

  const popularityScore = computeVodPopularityScore({
    rating,
    mirrorCount,
    year: resolvedYear,
    addedAt,
    nowSec
  });

  return {
    country,
    language,
    genres,
    primaryGenre: genres[0],
    quality,
    year: resolvedYear,
    addedAt,
    popularityScore
  };
}

/**
 * Compute a deterministic popularity score for sorting VOD "Popular" catalogs.
 * Combines:
 *  - rating (0..10, weighted heavily when present, neutral prior ~5.2 when missing)
 *  - mirrorCount (cross-portal availability = strong signal of mainstream demand)
 *  - recency boost (newer release year & recently added within 90 days)
 */
export function computeVodPopularityScore({
  rating = null,
  mirrorCount = 1,
  year = null,
  addedAt = null,
  nowSec = Math.floor(Date.now() / 1000)
} = {}) {
  const r = Number.isFinite(Number(rating)) && Number(rating) > 0
    ? Math.min(10, Math.max(0, Number(rating)))
    : null;
  const ratingComponent = r !== null ? r * 10 : 48; // 0..100 (unrated slightly below average rated)

  const mirrors = Math.max(1, Number(mirrorCount) || 1);
  // 1 mirror -> 0, 2 -> +14, 3 -> +22, 4 -> +28
  const mirrorComponent = Math.log2(mirrors) * 14;

  const currentYear = new Date(nowSec * 1000).getUTCFullYear();
  let yearComponent = 0;
  if (Number.isFinite(Number(year)) && Number(year) >= 1950) {
    const age = Math.max(0, currentYear - Number(year));
    if (age <= 1) yearComponent = 12;
    else if (age <= 3) yearComponent = 8;
    else if (age <= 7) yearComponent = 4;
    else if (age <= 15) yearComponent = 1;
  }

  let recencyComponent = 0;
  if (Number.isFinite(Number(addedAt)) && Number(addedAt) > 0) {
    const ageDays = Math.max(0, (nowSec - Number(addedAt)) / 86400);
    if (ageDays <= 14) recencyComponent = 8;
    else if (ageDays <= 45) recencyComponent = 4;
    else if (ageDays <= 90) recencyComponent = 2;
  }

  return Math.round((ratingComponent + mirrorComponent + yearComponent + recencyComponent) * 100) / 100;
}

export function getCountryDisplay(code) {
  if (!code) return null;
  const upper = String(code).toUpperCase();
  const meta = COUNTRY_META[upper];
  if (!meta) return { code: upper, name: upper, flag: '' };
  return { code: upper, name: meta.name, flag: meta.flag };
}
