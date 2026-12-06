import type { CrewAvailability } from '../discussion/availability';
import type { RemoteState } from '../discussion/remoteState';
import type { SessionView } from '../discussion/session';
import type { IdentityView } from '../identity/crewIdentity';
import type { ConversationActionId } from '../panels/conversationActions';
import type { ConversationMeta } from '../store/conversation';

/** Extension host to webview: what to show. */
export type StateMessage = {
  type: 'state';
  view: SessionView;
  /** The name people read for the crew: its display name, else its technical name, which the conversation keeps. */
  crewTitle: string;
  history: ConversationMeta[];
  /** Whose conversations the list holds: this crew's, or every crew's in the namespace behind a Moot's door. */
  scope: 'crew' | 'moot';
  /** One line about the crew for the empty state, e.g. "2 agents, coordinator x". */
  about: string;
  /** Where the page may link to. */
  links: ChatLinkState;
  /** Whether the crew can take a question now; absent until known, when the page lets the person send. */
  availability?: CrewAvailability;
  /** How the crew's door knows who is asking, and whether this person is signed in; absent until read. */
  identity?: IdentityView;
  /** The gateway's ids of the conversations the crew said have something new since they were last opened. */
  fresh: string[];
  /** Why the page stopped listening for new activity in the crew's conversations, when it did; the person reopens the chat to listen again. */
  stoppedListening?: string;
  /** Where each conversation stands on the crew, by the gateway's id, as the crew's state read says; absent for one it could not read. */
  states: Record<string, RemoteState>;
  /** Where a question that waits in the crew's queue stands, by the gateway's id: how many questions are ahead of it. */
  queued: Record<string, number>;
};

/** The agents whose source is open in the workspace, and whether a dashboard URL is set. */
export interface ChatLinkState {
  agents: string[];
  dashboard: boolean;
}

/** Extension host to webview. `prefill` puts text in the input for the person to finish and send. */
export type HostMessage = StateMessage | { type: 'prefill'; text: string };

/** Webview to extension host. */
export type WebviewMessage =
  | { type: 'ready' }
  /** The page shows a state now; its text, so the extension knows what the person sees. */
  | { type: 'shown'; text: string }
  /** The page script hit an error. */
  | { type: 'error'; message: string }
  | { type: 'send'; text: string }
  | { type: 'stop' }
  | { type: 'new' }
  | { type: 'open'; id: string }
  | { type: 'copy' }
  | { type: 'copyMessage'; index: number }
  /** Asks the question behind message `index` again, as a new turn. */
  | { type: 'reask'; index: number }
  | { type: 'export' }
  | { type: 'rename' }
  | { type: 'delete' }
  /** Stops, pauses, resumes or deletes a conversation on the crew; of the conversation shown when `id` is absent, else of the saved conversation `id`. */
  | { type: 'conversationAction'; action: ConversationActionId; id?: string }
  /** Signs the person in at the identity provider the crew names. */
  | { type: 'signIn' }
  /** Opens the setting that names the ServiceAccount a token is made for. */
  | { type: 'openTokenSetting' }
  /** Opens the Edit Moot form of the Moot the crew runs in, where anonymous asking is turned on for a try-out. */
  | { type: 'editMoot' }
  /** Opens the page that says how a crew's door checks who is asking. */
  | { type: 'openIdentityDocs' }
  /** Opens where an agent is defined: the Agent and its PromptModules in the workspace. */
  | { type: 'openAgentSource'; agent: string }
  /** Opens the turn that message `index` ends in the Kubemoot dashboard. */
  | { type: 'openTurnInDashboard'; index: number };
