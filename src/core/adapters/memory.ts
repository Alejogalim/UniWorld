import type { CareerIdea, CareerReaction, CounselorWeights, Provider } from '../contracts';
import type {
  CachedPage,
  CounselorPersistence,
  CounselorSession,
  PageCache,
  StoredMessage,
} from '../ports';

export class InMemoryPageCache implements PageCache {
  private readonly entries = new Map<string, CachedPage>();

  async get(url: string): Promise<CachedPage | null> {
    return this.entries.get(url) ?? null;
  }

  async put(url: string, page: CachedPage): Promise<void> {
    this.entries.set(url, page);
  }
}

export class InMemoryCounselorStore implements CounselorPersistence {
  private nextSession = 1;
  private nextCareer = 1;
  private readonly sessions = new Map<number, CounselorSession>();
  private readonly messages = new Map<number, StoredMessage[]>();
  private readonly careers = new Map<number, CareerIdea[]>();

  async createSession(provider: Provider, weights?: CounselorWeights | null): Promise<number> {
    const id = this.nextSession++;
    this.sessions.set(id, { id, provider, weights: weights ?? null });
    this.messages.set(id, []);
    this.careers.set(id, []);
    return id;
  }

  async getSession(sessionId: number): Promise<CounselorSession | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  async setWeights(sessionId: number, weights: CounselorWeights): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) session.weights = weights;
  }

  async addMessage(sessionId: number, message: StoredMessage): Promise<void> {
    const list = this.messages.get(sessionId) ?? [];
    list.push(message);
    this.messages.set(sessionId, list);
  }

  async listMessages(sessionId: number): Promise<StoredMessage[]> {
    return [...(this.messages.get(sessionId) ?? [])];
  }

  async saveCareerIdeas(
    sessionId: number,
    ideas: Omit<CareerIdea, 'id' | 'saved'>[],
  ): Promise<CareerIdea[]> {
    const list = this.careers.get(sessionId) ?? [];
    const saved = ideas.map((idea) => ({ ...idea, id: String(this.nextCareer++), saved: false }));
    list.push(...saved);
    this.careers.set(sessionId, list);
    return saved;
  }

  async listCareerIdeas(sessionId: number): Promise<CareerIdea[]> {
    return [...(this.careers.get(sessionId) ?? [])];
  }

  async listSavedCareers(): Promise<CareerIdea[]> {
    return [...this.careers.values()].flat().filter((career) => career.saved).reverse();
  }

  async setCareerSaved(careerId: string, saved: boolean): Promise<void> {
    for (const list of this.careers.values()) {
      const career = list.find((entry) => entry.id === careerId);
      if (career) career.saved = saved;
    }
  }

  async setCareerReaction(careerId: string, reaction: CareerReaction | null): Promise<void> {
    for (const list of this.careers.values()) {
      const career = list.find((entry) => entry.id === careerId);
      if (career) career.reaction = reaction;
    }
  }

  async listCareerReactions(sessionId: number): Promise<CareerReaction[]> {
    return (this.careers.get(sessionId) ?? [])
      .map((career) => career.reaction)
      .filter((reaction): reaction is CareerReaction => Boolean(reaction));
  }
}
