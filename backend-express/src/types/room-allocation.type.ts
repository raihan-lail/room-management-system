type RoomAllocationImportRow = {
  siteName: string;
  locationName: string;
  floorName: string;
  roomName: string;
  purpose: string;
  description: string | null;
  notes: string | null;
  excelRow: number;
};

type RoomAllocationRowError = {
  row: number;
  roomName?: string;
  message: string;
};

export type { RoomAllocationImportRow, RoomAllocationRowError };
