export type UiDensity = 'comfortable' | 'compact';
export type UiAccent = 'sky' | 'emerald' | 'violet' | 'amber';

export interface EpgSlot {
  title: string;
  description?: string;
  category?: string;
  start?: string;
  end?: string;
  startIso?: string;
  endIso?: string;
  startMs?: number;
  endMs?: number;
}

export interface RecentWatchItem {
  kind: 'live' | 'movie' | 'episode';
  id: string;
  channelId?: string;
  title: string;
  subtitle?: string;
  logo?: string | null;
  watchedAt: number;
}

export type TabId =
  | 'overview'
  | 'analytics'
  | 'livetv'
  | 'guide'
  | 'vod'
  | 'sources'
  | 'portals'
  | 'docs'
  | 'scans'
  | 'services'
  | 'clients'
  | 'settings';

export interface SummaryCounts {
  total_sources: number;
  active_sources: number;
  active_channels: number;
  playable_sources: number;
  valid_media_sources: number;
  iptv_playlists: number;
  dead_sources: number;
  hidden_channels?: number;
}

export interface ScanProgress {
  running: boolean;
  paused?: boolean;
  phase: string;
  scanId?: number;
  tested?: number;
  total?: number;
  playable?: number;
  dead?: number;
  validMedia?: number;
  linksPerSec?: number;
  etaSec?: number | null;
  startedAt?: string;
}

export interface SmartInsight {
  severity: 'ok' | 'info' | 'warn' | 'critical';
  title: string;
  detail: string;
  action?: {
    type: string;
    label: string;
    tab?: string;
    stage?: string;
    activeOnly?: boolean;
  };
}

export interface ScanRecord {
  id: number;
  trigger: string;
  status: string;
  started_at: string;
  finished_at?: string;
  tested_urls?: number;
  playable_count?: number;
  media_count?: number;
  dead_count?: number;
  links_per_sec?: number;
  el_delay_p99_ms?: number;
  notes?: string;
  expansion_diagnostics?: string;
}

export interface ProviderBreakdownItem {
  hostname: string;
  activeChannels: number;
  activeStreams: number;
}

export interface HostStatItem {
  hostname: string;
  total_requests: number;
  success_count: number;
  timeouts: number;
  rate_limited_429: number;
  conn_resets: number;
  avg_latency_ms?: number;
}

export interface ActivityEntry {
  id?: number;
  at: string;
  level: 'ok' | 'info' | 'warn' | 'bad';
  message: string;
}

export interface HealthCheck {
  name: string;
  ok: boolean;
  detail?: string;
  statusCode?: number | null;
  latencyMs?: number | null;
  error?: string | null;
}

export interface HealthReport {
  overall: 'ok' | 'degraded' | 'down' | string;
  checkedAt?: string;
  checks?: HealthCheck[];
}

export interface TunnelInfo {
  host: string;
  manifestUrl: string;
  maskedUrl: string;
}

export interface StatusResponse {
  counts: SummaryCounts;
  progress: ScanProgress;
  recentScans: ScanRecord[];
  providerBreakdown: ProviderBreakdownItem[];
  hostStats: HostStatItem[];
  vod: {
    movies: number;
    series: number;
    adultMovies: number;
    adultSeries: number;
    portals: number;
    generatedAt: string | null;
    lastLoadedAt: string | null;
    portalTelemetry: Array<{
      host: string;
      kbPerSec: number | null;
      maxConnections: number | null;
      activeCons: number | null;
      expDate: string | null;
      status: string | null;
    }>;
  };
  surfacing: {
    catalogCount: number;
    liveChannels: number;
    liveStreams: number;
    movies: number;
    series: number;
    nsfwMovies: number;
    nsfwSeries: number;
    totalItems: number;
  };
  health: HealthReport | null;
  tunnel: TunnelInfo | null;
  insights: SmartInsight[];
  activity: ActivityEntry[];
  config: Record<string, unknown>;
}

export interface HealthScoreItem {
  key: string;
  score: number;
  grade: string;
  total: number;
  alive: number;
  alivePct: number;
  hdPct: number;
  medianLatencyMs: number | null;
  mismatches: number;
}

export interface TelemetryChartsResponse {
  scanHistory: Array<{
    id: number;
    trigger: string;
    status: string;
    startedAt: string;
    tested: number;
    playable: number;
    dead: number;
    media: number;
    linksPerSec: number;
    elDelayP99Ms: number;
    successRate: number;
  }>;
  funnel: {
    total: number;
    reachablePlus: number;
    playlists: number;
    validMediaPlus: number;
    playable: number;
    active: number;
    dead: number;
    filteredOut: number;
  };
  qualities: Array<{ label?: string; quality?: string; count: number }>;
  videoCodecs: Array<{ label?: string; codec?: string; count: number }>;
  protocols: Array<{ label?: string; protocol?: string; count: number }>;
  topErrors: Array<{ error: string; count: number }>;
  topLiveGenres: Array<{ genre: string; channels?: number; streams?: number; count?: number }>;
  vodTopMovieGenres: Array<{ genre: string; count: number }>;
  vodTopSeriesGenres: Array<{ genre: string; count: number }>;
  portalScatter: Array<{
    id: string;
    host: string;
    kbPerSec: number;
    activeCons: number;
    maxConnections: number;
    status: string;
    expDate: string | null;
  }>;
  hostReliability: Array<{
    hostname: string;
    totalRequests: number;
    successCount: number;
    successRate: number;
    timeouts: number;
    rateLimited: number;
    connResets: number;
    avgLatencyMs: number;
  }>;
  providerScores?: HealthScoreItem[];
  groupScores?: HealthScoreItem[];
  topology: {
    liveChannels: number;
    liveStreams: number;
    totalSources: number;
    movies: number;
    series: number;
    vodPortals: number;
    scannerRunning: boolean;
    relayEnabled: boolean;
    epgEnabled: boolean;
    proxyOk: boolean | null;
    tunnelOk: boolean;
    tunnelHost: string | null;
    kodiZipReady: boolean;
  };
}

export interface UpdaterTick {
  currentVersion: string;
  serverVersion?: string;
  desktopVersion?: string | null;
  latestVersion: string | null;
  serverUpdateAvailable?: boolean;
  desktopUpdateAvailable?: boolean;
  updateAvailable: boolean;
  releaseTag: string | null;
  checking: boolean;
  updating: boolean;
  progress: string | null;
  restartRequired: boolean;
  desktopRestartRequired?: boolean;
}

export interface UpdaterStatus extends UpdaterTick {
  repo: string;
  runningDesktopVersion?: string | null;
  systemPackageVersion?: string | null;
  desktopPackageManager?: string | null;
  releaseName: string | null;
  releaseNotes: string;
  releaseUrl: string | null;
  publishedAt: string | null;
  assets: Array<{ name: string; size: number; downloadUrl: string }>;
  lastCheckedAt: string | null;
  appliedVersion: string | null;
  manualInstallCommand?: string | null;
  error: string | null;
  logs: string[];
  settings: {
    autoUpdateEnabled: boolean;
    autoUpdateInstall: boolean;
    autoUpdateIntervalHours: number;
  };
}

export interface RelaySession {
  id: string;
  sourceId: number | null;
  channelName: string;
  host: string;
  clients: string[];
  viewers: number;
  multiplexed: boolean;
  failovers: number;
  startedAt: string;
  durationSec: number;
  bytesSent: number;
  bitrateKbps: number;
}

export interface RelayTelemetry {
  activeUpstream: number;
  maxConcurrent: number;
  totalViewers: number;
  totalBitrateKbps: number;
  multiplexedSaves: number;
  sessions: RelaySession[];
}

export interface SseTickPayload {
  ts: number;
  progress: ScanProgress;
  counts: SummaryCounts;
  vod: {
    movies: number;
    series: number;
    adultMovies: number;
    adultSeries: number;
    portals: number;
  };
  docCleanJob: DocCleanJob | null;
  vodImportJob: {
    running: boolean;
    mode: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    exitCode: number | null;
    tail: string[];
  };
  updater?: UpdaterTick | null;
  relay?: RelayTelemetry | null;
  health: HealthReport | null;
}

export interface DocCleanJob {
  running: boolean;
  inputFile: string | null;
  format: string;
  startedAt: string | null;
  progress: {
    phase?: string;
    totalQueued?: number;
    httpCompleted?: number;
    playableFound?: number;
    tested?: number;
    total?: number;
    playable?: number;
  } | null;
  lastResult: {
    outputFile?: string | null;
    inputFile?: string;
    parsedLinks?: number;
    testedUrls?: number;
    workingStreams?: number;
    workingChannels?: number;
    written?: boolean;
    message?: string;
  } | null;
  lastError: string | null;
}

export interface ChannelStream {
  id: number;
  rawName?: string;
  rawTvgId?: string | null;
  url?: string;
  sourceType?: string | null;
  stage?: string;
  resolution?: string | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
  latencyMs?: number | null;
  consecutiveFailures?: number;
  presentInDoc?: boolean;
  hasHeaders?: boolean;
  playableVerifiedAt?: string | null;
}

export interface CountryFacet {
  code: string;
  name: string;
  flag: string;
  count: number;
}

export interface NamedFacet {
  name: string;
  count: number;
}

export interface DecadeFacet {
  id: string;
  label: string;
  minYear: number;
  maxYear: number;
  count: number;
}

export interface ChannelFacets {
  countries: CountryFacet[];
  languages: NamedFacet[];
  categories: NamedFacet[];
  qualities: { '4k': number; '1080p': number; '720p': number };
}

export interface VodFacets {
  countries: CountryFacet[];
  languages: NamedFacet[];
  categories: NamedFacet[];
  qualities: NamedFacet[];
  decades: DecadeFacet[];
  groups: Array<{ genre: string; count: number }>;
}

export interface ChannelItem {
  id: string;
  name: string;
  group?: string;
  genre?: string;
  category?: string;
  country?: string | null;
  countryName?: string | null;
  countryFlag?: string | null;
  language?: string | null;
  createdAt?: string | null;
  playCount?: number;
  logo?: string | null;
  epgTvgId?: string | null;
  userEdited?: boolean;
  inGrace?: boolean;
  isFavorite?: boolean;
  isGroupHidden?: boolean;
  streamCount?: number;
  bestSourceId?: number | null;
  bestResolution?: string | null;
  bestVideoCodec?: string | null;
  bestAudioCodec?: string | null;
  bestSourceType?: string | null;
  bestLatencyMs?: number | null;
  labelMismatch?: string | null;
  epgNow?: EpgSlot | null;
  epgNext?: EpgSlot | null;
  streams?: ChannelStream[];
}

export interface GroupStat {
  group: string;
  channels: number;
  streams: number;
  hidden: boolean;
}

export interface VodItem {
  id: string;
  kind: 'movie' | 'series';
  name: string;
  group: string;
  poster: string | null;
  year: string | number | null;
  rating: string | number | null;
  isAdult: boolean;
  country?: string | null;
  countryName?: string | null;
  countryFlag?: string | null;
  language?: string | null;
  genres?: string[];
  primaryGenre?: string | null;
  quality?: string | null;
  addedAt?: number | null;
  mirrorCount?: number;
  popularityScore?: number | null;
}

export interface SourceItem {
  id: number;
  channel_id?: string | null;
  raw_name: string;
  group_title?: string;
  url: string;
  masked_url: string;
  stage: string;
  source_type?: string;
  origin_type?: string;
  is_active: number;
  resolution?: string | null;
  video_codec?: string | null;
  audio_codec?: string | null;
  latency_ms?: number | null;
  last_error?: string | null;
  last_checked_at?: string | null;
  grace_until?: string | null;
}

export interface PortalEntry {
  id: string;
  host: string;
  maskedUrl: string;
  inCache: boolean;
  kbPerSec: number | null;
  activeCons: number | null;
  maxConnections: number | null;
  status: string | null;
  expDate: string | null;
}

export interface SystemdServiceInfo {
  unit: string;
  available: boolean;
  loadState?: string;
  activeState: string;
  subState: string;
  pid?: number;
  memoryBytes?: number | null;
  activeSince?: string | null;
  nextElapse?: string | null;
  error?: string;
}

export interface SettingsSchemaField {
  type: 'int' | 'bool' | 'enum' | 'list' | 'string';
  min?: number;
  max?: number;
  values?: string[];
  envKey: string;
  label: string;
  scope?: 'live' | 'next_scan' | 'next_import' | 'restart';
}

export interface BackupFileItem {
  name: string;
  size: number;
  mtime: string;
}
