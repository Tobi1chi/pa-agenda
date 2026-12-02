export interface Repeat {
  every: "day" | "weekday" | "week" | "month" | "year";
  until?: string;
}

export interface AgendaEvent {
  id: string;
  title: string;
  start: string;
  end?: string;
  allDay?: boolean;
  location?: string;
  notes?: string;
  source: string;
  repeat?: Repeat;
}

export interface Todo {
  id: string;
  title: string;
  notes?: string;
  due?: string;
  done: boolean;
  createdAt: string;
  doneAt?: string;
  source: string;
}

export type NewEvent = Omit<AgendaEvent, "id" | "source"> & { source?: string };
export type EventPatch = Partial<Pick<AgendaEvent, "title" | "start" | "allDay">> & {
  end?: string | null;
  location?: string | null;
  notes?: string | null;
  repeat?: { every?: string; until?: string | null } | null;
};
export type NewTodo = Pick<Todo, "title" | "notes" | "due">;
export type TodoPatch = Partial<Pick<Todo, "title" | "done">> & {
  notes?: string | null;
  due?: string | null;
};
export interface EventRange { from: string; to: string }
export interface RemoveEventOptions { occurrence?: string | boolean }

export interface PaAgenda {
  readonly timeZone: string;
  toInstant(value: string): string;
  events(range: EventRange): AgendaEvent[];
  readEvent(id: string): AgendaEvent | undefined;
  addEvent(event: NewEvent): AgendaEvent;
  updateEvent(id: string, patch: EventPatch): AgendaEvent;
  removeEvent(id: string, options?: RemoveEventOptions): boolean;
  todos(options?: { includeDone?: boolean }): Todo[];
  addTodo(todo: NewTodo): Todo;
  updateTodo(id: string, patch: TodoPatch): Todo;
  removeTodo(id: string): boolean;
  onChange(cb: () => void): () => void;
}

export class AgendaError extends Error {}
