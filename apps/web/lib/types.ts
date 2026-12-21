export interface NotificationItem {
  id: string;
  kind: string;
  titleAr: string;
  bodyAr: string | null;
  link: string | null;
  readAt: string | null;
  createdAt: string;
}
