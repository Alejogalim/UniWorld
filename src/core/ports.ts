/**
 * Dependency ports. The core never imports Tauri, Bun or the DOM directly:
 * the app passes adapters backed by the shared Rust HTTP client, the typed Rust store commands
 * (`db_*`, see src-tauri/src/store.rs) and the OS keychain, while scripts pass Bun-backed ones.
 */
import type {
  CareerIdea,
  CareerReaction,
  CounselorWeights,
  Profile,
  Provider,
} from './contracts';
import type { UniversityRecord } from './grounding/types';

export interface HttpRequestInit {
  method?: string;
  headers?: Record<string, string>;
  /** A JSON body with `"stream": true` makes the adapter return the response body as a stream. */
  body?: string;
  signal?: AbortSignal;
}

export interface HttpResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
  json(): Promise<unknown>;
  /** Present on fetch-compatible adapters; enables token streaming. */
  body?: ReadableStream<Uint8Array> | null;
  /** Final URL after redirects, when the adapter exposes it. */
  url?: string;
}

export interface HttpClient {
  fetch(url: string, init?: HttpRequestInit): Promise<HttpResponseLike>;
}

export interface SecretStore {
  /** Returns the API key for a provider, or null when not configured. */
  get(provider: Provider): Promise<string | null>;
  /**
   * A non-AI key stored in the same OS keychain under its own account name (today the College
   * Scorecard key). Absent when a store only knows AI providers; callers fall back.
   */
  getAccount?(account: string): Promise<string | null>;
}

export interface SettingsStore {
  /** Model ID for one provider; falls back to that provider's built-in default. */
  getModel(provider?: Provider): Promise<string | null>;
  /** Which provider the counselor should prefer. */
  getDefaultProvider?(): Promise<Provider | null>;
}

export interface ProfileStore {
  get(): Promise<Profile | null>;
  /** Writes what the counselor learned (facts, weights) back to the profile. */
  save?(profile: Profile): Promise<void>;
}

export interface Logger {
  debug?(message: string): void;
  info?(message: string): void;
  warn?(message: string): void;
  error?(message: string): void;
}

// ---------- University registry (read-only ROR index) ----------

/**
 * A pool row: what the matcher scores a candidate on. The full record (city,
 * lat/lng, continent) is fetched once, only for the winner.
 */
export type RegistryCandidate = Omit<UniversityRecord, 'continent' | 'city' | 'lat' | 'lng'>;

/** One name hit, mirroring the matcher's `NameEntry`. */
export interface RegistryNameEntry {
  record: UniversityRecord;
  reason: 'name' | 'alias' | 'acronym';
}

/**
 * The index lookups `RorStore` needs. Matching stays in the core (it is the
 * spec the tests pin down); the port only answers exact key questions so the
 * 31k-record registry never has to be loaded or parsed on the UI thread.
 *
 * Keys are already normalized by the caller (`normalizeText`, `normalizedName`,
 * `domainCandidates`, `nameTokens`, `normalizeRorId`): the store keeps the
 * semantics, the port keeps them cheap.
 */
export interface RegistryPort {
  /** Records in the registry (deduped by ROR id). */
  size(): Promise<number>;
  /** `rorId` is already normalized with `normalizeRorId`. */
  byRorId(rorId: string): Promise<UniversityRecord | null>;
  /** Exact stopword-stripped name key → name/alias/acronym entries. */
  nameEntries(key: string): Promise<RegistryNameEntry[]>;
  /** Exact full name key (`normalizeText`, before stopword removal). */
  fullNameEntries(key: string): Promise<RegistryNameEntry[]>;
  /** Records reachable from any of the host / registrable-domain candidates. */
  domainRecords(candidates: string[]): Promise<RegistryCandidate[]>;
  /** Records whose name, aliases or acronyms contain any of the tokens. */
  tokenRecords(tokens: string[]): Promise<RegistryCandidate[]>;
  /** Every record of one country, in registry order. */
  countryRecords(countryCode: string): Promise<RegistryCandidate[]>;
}

// ---------- Persistence ports (SQL in the app, JSON in the CLI) ----------

export interface CachedPage {
  /** Final URL after redirects. */
  url: string;
  title: string | null;
  text: string;
  /** Raw HTML (capped) so cached pages can still yield same-site links. */
  html?: string;
  fetchedAt: string;
}

/** Raw fetched page text, so repeat searches and the detail page skip the network. */
export interface PageCache {
  get(url: string): Promise<CachedPage | null>;
  put(url: string, page: CachedPage): Promise<void>;
}

export interface CounselorSession {
  id: number;
  provider: Provider;
  weights: CounselorWeights | null;
}

export interface StoredMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface CounselorPersistence {
  createSession(provider: Provider, weights?: CounselorWeights | null): Promise<number>;
  getSession(sessionId: number): Promise<CounselorSession | null>;
  setWeights(sessionId: number, weights: CounselorWeights): Promise<void>;
  addMessage(sessionId: number, message: StoredMessage): Promise<void>;
  listMessages(sessionId: number): Promise<StoredMessage[]>;
  /** Appends cards; each returned card carries its stored id and saved flag. */
  saveCareerIdeas(
    sessionId: number,
    ideas: Omit<CareerIdea, 'id' | 'saved'>[],
  ): Promise<CareerIdea[]>;
  listCareerIdeas(sessionId: number): Promise<CareerIdea[]>;
  /** Saved career cards across all sessions, newest first (Finder chips). */
  listSavedCareers(): Promise<CareerIdea[]>;
  setCareerSaved(careerId: string, saved: boolean): Promise<void>;
  /** The student's reactions in a session, newest last. */
  setCareerReaction(careerId: string, reaction: CareerReaction | null): Promise<void>;
  listCareerReactions(sessionId: number): Promise<CareerReaction[]>;
}

export interface CoreDeps {
  http: HttpClient;
  secrets: SecretStore;
  settings?: SettingsStore;
  profile: ProfileStore;
  pages?: PageCache;
  counselorStore?: CounselorPersistence;
  /** Directory used by the CLI for its JSON cache. Unused in the app. */
  cacheDir?: string;
  logger?: Logger;
  /** Injectable clock for tests. */
  now?: () => Date;
}
