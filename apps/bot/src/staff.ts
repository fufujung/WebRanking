import type { Api } from "./api.js";

/**
 * Bank's helpers (ผู้ช่วย) from the website who linked their Discord account. The bot treats them as
 * organizers in every server it trusts, the same as someone with Manage Server, except for the trash
 * bin, which stays Bank's. The list follows the website: turning a helper off there takes it away here.
 */
export class StaffList {
  private ids = new Set<string>();

  has(discordId: string | null | undefined) {
    return Boolean(discordId) && this.ids.has(discordId!);
  }

  set(ids: string[]) {
    this.ids = new Set(ids);
  }

  /** Keeps the old list when the API can't be reached, so a restart of the API doesn't lock helpers out for a round. */
  async refresh(api: Pick<Api, "get">) {
    try {
      const { discordIds } = await api.get<{ discordIds: string[] }>("/staff/discord");
      this.set(discordIds);
    } catch {
      // Try again next round.
    }
  }
}

export const staffList = new StaffList();
