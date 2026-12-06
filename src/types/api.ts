export interface DdbApiResponse<T> {
  id: number;
  success: boolean;
  message: string;
  data: T;
  pagination: unknown | null;
}

export interface DdbErrorResponse {
  success: false;
  message: string;
  data: {
    serverMessage: string;
    errorCode: string;
  };
}

export interface DdbCampaignResponse {
  status: string;
  data: DdbCampaign[];
}

export interface DdbCampaign {
  id: number;
  name: string;
  dmId: number;
  dmUsername: string;
  playerCount: number;
  dateCreated: string;
  characters?: DdbCampaignCharacter2[];
}

export interface DdbCampaignCharacter {
  characterId: number;
  characterName: string;
  userId: number;
  username: string;
}

export interface DdbCampaignCharacter2 {
  id: number;
  name: string;
  userId: number;
  userName: string;
  avatarUrl: string;
  characterStatus: number;
  isAssigned: boolean;
}

/** One entry from the per-user character list (character/v5/characters/list). */
export interface DdbUserCharacter {
  id: number;
  name: string;
  level: number;
  raceName: string | null;
  classDescription: string | null; // e.g. "Druid/Circle of the Moon"
  campaignId: number | null;
  campaignName: string | null;
}

export interface DdbUserCharacterList {
  characters: DdbUserCharacter[] | null;
}
