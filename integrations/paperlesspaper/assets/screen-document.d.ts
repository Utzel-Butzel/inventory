export type ScreenDesign = { html: string; css: string };
export type ScreenEvent = {
  title: string;
  startsAt: string;
  endsAt: string;
  organizer?: string;
  attendeeCount?: number;
};
export type ScreenRoom = {
  room: {
    resourceId?: string;
    name: string;
    location?: string | null;
    capacity?: number | null;
    resourceStatus?: string;
  };
  current: ScreenEvent | null;
  upcoming: ScreenEvent[];
};
export type ScreenData = {
  name: string;
  language: string;
  generatedAt: string;
  options: {
    layout: string;
    timeZone: string;
    timeFormat: string;
    theme: string;
    logo: string;
    showTitles: boolean;
    showOrganizer: boolean;
    showCalendar: boolean;
    showQr: boolean;
  };
  rooms: ScreenRoom[];
  qrMatrix: boolean[][] | null;
};
export const starterDesign: ScreenDesign;
export function screenDocument(design: ScreenDesign, data: ScreenData): string;
