export interface NotifierMessage {
  /** The message as plain text. Always present, so every destination has something it can show. */
  text: string;
  /** The same message in Markdown, for destinations that render it. */
  markdown?: string;
}

/**
 * Somewhere a short message can be posted for a team to read, such as a chat channel.
 * Rejects with PortUnavailableError('notifier') when the message could not be handed over.
 */
export interface Notifier {
  send(message: NotifierMessage): Promise<void>;
}
