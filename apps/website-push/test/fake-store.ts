// An in-memory DeliveryStore that follows the same rules as store.ts: the same eligibility, the same lease,
// the same states. Tests use it so they need no database. The SQL itself is tested in store.test.ts.

import type { ClaimedStory, DeliveryStore, Recorded } from "../src/store.js";

export interface FakePost {
  id: string;
  draftId: string;
  text: string;
  cardKey: string | null;
  publishedAt: Date;
  postedBy: string | null;
  location: string | null;
  manual: boolean;
  correctedAt?: Date;
  permalink: string | null;
  recalledAt: Date | null;
}

interface Delivery {
  postId: string;
  state: "pending" | "sent" | "failed";
  attempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  websiteId: string | null;
  websiteUrl: string | null;
  image: string | null;
  sentAt?: Date;
  revision?: Date;
  updateSince?: Date;
}

export class FakeStore implements DeliveryStore {
  readonly posts = new Map<string, FakePost>();
  readonly deliveries = new Map<string, Delivery>();

  constructor(private readonly startAt: Date, private readonly now: () => Date) {}

  /** Adds a Copy & Mark Posted row, as copyPosted in packages/db/src/desk.ts would */
  addCopyPosted(p: Omit<FakePost, "manual" | "permalink" | "recalledAt" | "postedBy" | "location"> & Partial<Pick<FakePost, "postedBy" | "location" | "recalledAt">>): void {
    this.posts.set(p.id, { postedBy: null, location: null, recalledAt: null, ...p, manual: true, permalink: null });
  }

  /** An Undo: the row is hard-deleted, as undoCopyPosted does */
  undo(postId: string): void {
    this.posts.delete(postId);
  }

  private age(p: FakePost): number {
    return (this.now().getTime() - p.publishedAt.getTime()) / 1000;
  }

  async enqueueDue(delaySeconds: number, maxAgeSeconds: number): Promise<number> {
    let n = 0;
    for (const p of this.posts.values()) {
      if (!p.manual || p.permalink !== null || p.recalledAt !== null) continue;
      if (p.publishedAt < this.startAt || this.age(p) < delaySeconds || this.age(p) > maxAgeSeconds) continue;
      if (this.deliveries.has(p.id)) continue;
      this.deliveries.set(p.id, { postId: p.id, state: "pending", attempts: 0, nextAttemptAt: this.now(), lastError: null, websiteId: null, websiteUrl: null, image: null });
      n += 1;
    }
    return n;
  }

  async enqueueCorrections(): Promise<number> {
    let n = 0;
    for (const d of this.deliveries.values()) {
      const p = this.posts.get(d.postId);
      if (!p || !d.sentAt || d.state === "pending" || p.correctedAt?.getTime() === d.revision?.getTime()) continue;
      Object.assign(d, { state: "pending", attempts: 0, nextAttemptAt: this.now(), updateSince: this.now(), revision: p.correctedAt });
      n += 1;
    }
    return n;
  }

  private ageOf(d: Delivery, p: FakePost): number {
    return d.updateSince ? (this.now().getTime() - d.updateSince.getTime()) / 1000 : this.age(p);
  }

  async expireOld(maxAgeSeconds: number): Promise<number> {
    let n = 0;
    for (const d of this.deliveries.values()) {
      const p = this.posts.get(d.postId);
      if (d.state !== "pending" || d.nextAttemptAt > this.now() || (p && this.ageOf(d, p) <= maxAgeSeconds)) continue;
      Object.assign(d, { state: "failed", lastError: p ? "too old to send" : "no longer posted" });
      n += 1;
    }
    return n;
  }

  async claim(leaseSeconds: number, maxAgeSeconds: number): Promise<ClaimedStory | null> {
    const d = [...this.deliveries.values()]
      .filter((x) => x.state === "pending" && x.nextAttemptAt <= this.now() && this.posts.get(x.postId)?.recalledAt === null && this.ageOf(x, this.posts.get(x.postId)!) <= maxAgeSeconds)
      .sort((a, b) => a.nextAttemptAt.getTime() - b.nextAttemptAt.getTime())[0];
    if (!d) return null;
    d.nextAttemptAt = new Date(this.now().getTime() + leaseSeconds * 1000);
    const p = this.posts.get(d.postId)!;
    d.revision = p.correctedAt;
    return { correctedAt: p.correctedAt ?? null, postId: p.id, draftId: p.draftId, postText: p.text, postedAt: p.publishedAt, location: p.location, postedBy: p.postedBy, cardKey: p.cardKey, attempts: d.attempts };
  }

  async markSent(postId: string, result: Recorded): Promise<void> {
    const d = this.deliveries.get(postId)!;
    Object.assign(d, { sentAt: this.now(), state: "sent", websiteId: result.websiteId, websiteUrl: result.websiteUrl, image: result.image, attempts: d.attempts + 1, lastError: null });
  }

  async markRetry(postId: string, attempts: number, waitMs: number, error: string): Promise<void> {
    const d = this.deliveries.get(postId)!;
    if (d.state === "pending") Object.assign(d, { attempts, nextAttemptAt: new Date(this.now().getTime() + waitMs), lastError: error });
  }

  async markFailed(postId: string, attempts: number, error: string): Promise<void> {
    const d = this.deliveries.get(postId)!;
    if (d.state === "pending") Object.assign(d, { state: "failed", attempts, lastError: error });
  }
}
