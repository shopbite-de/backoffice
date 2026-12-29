import type { DiningRoom, DiningTable, RoomPlan } from "#shared/types/backoffice";

/*
 * Changes of the plan of rooms and tables. Every one starts from the plan that was read last and is saved as a whole;
 * after "somebody else has changed the tables" the same change is made to the present plan.
 */

/** Without the fields that only the server fills. */
export const plainRooms = (plan: RoomPlan): DiningRoom[] =>
  plan.rooms.map((room) => ({
    ...room,
    tables: room.tables.map(({ id, name, minPeople, maxPeople, active }) => ({
      id,
      name,
      minPeople,
      maxPeople,
      active,
    })),
  }));

function placed<T>(list: T[], item: T, position: number): T[] {
  const next = [...list];
  next.splice(Math.max(0, Math.min(position, list.length)), 0, item);
  return next;
}

/** Adds the table or replaces the one with its id, at this position (from 0) of this room. */
export const withTable = (rooms: DiningRoom[], table: DiningTable, roomId: string, position: number): DiningRoom[] =>
  withoutTable(rooms, table.id).map((room) =>
    room.id === roomId ? { ...room, tables: placed(room.tables, table, position) } : room,
  );
export const withoutTable = (rooms: DiningRoom[], id: string): DiningRoom[] =>
  rooms.map((room) => ({ ...room, tables: room.tables.filter((t) => t.id !== id) }));

/** The same for a room, which keeps the tables it has in the plan. */
export function withRoom(rooms: DiningRoom[], room: Omit<DiningRoom, "tables">, position: number): DiningRoom[] {
  const tables = rooms.find((r) => r.id === room.id)?.tables ?? [];
  return placed(withoutRoom(rooms, room.id), { ...room, tables }, position);
}
export const withoutRoom = (rooms: DiningRoom[], id: string): DiningRoom[] => rooms.filter((r) => r.id !== id);

/** "T3" → "T4", "Tisch 9" → "Tisch 10"; "" when the last name has no number at its end, or the next one is taken. */
export function nextName(rooms: DiningRoom[], last: string | undefined): string {
  if (!last) return "1";
  const match = /^(.*?)(\d{1,9})$/.exec(last);
  if (!match) return "";
  const names = new Set(rooms.flatMap((r) => r.tables.map((t) => t.name)));
  const width = match[2]!.startsWith("0") ? match[2]!.length : 0;
  const name = `${match[1]}${String(Number(match[2]) + 1).padStart(width, "0")}`;
  return names.has(name) ? "" : name;
}
