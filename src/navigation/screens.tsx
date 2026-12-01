/**
 * MODULE-LEVEL screen components for the root stack. Nothing here is created during render, so a
 * navigation, sidebar or language change never remounts a screen (fixes the old remount storm).
 *
 * - Every screen is TypeScript (src/screens) and reads the live language itself (useT /
 *   useLanguage). Meeting details and the edit form read the live meeting from `meetingId`.
 * - Landing (src/screens/auth) has the language switch and the Terms/Privacy consent itself.
 * - Privacy / Terms (src/screens/legal): outside the Main group (no header there) the standalone
 *   variants draw their own top bar.
 */
import { AssistantScreen } from '../screens/assistant/AssistantScreen';
import { AIInsightsScreen as AIInsights } from '../screens/insights/AIInsightsScreen';
import { CalendarScreen as CalendarView } from '../screens/calendar/CalendarScreen';
import { CalendarSyncScreen as CalendarSync } from '../screens/calendarSync/CalendarSyncScreen';
import { ChooseCreationMethodScreen as ChooseCreationMethod } from '../screens/create/ChooseCreationMethodScreen';
import { DashboardScreen as Dashboard } from '../screens/home/DashboardScreen';
import { MeetingsListScreen as MeetingsList } from '../screens/meetings/list/MeetingsListScreen';
import { AlertSettingsScreen as AlertSettings } from '../screens/alerts/AlertSettingsScreen';
import { EmailAuthScreen as EmailAuth } from '../screens/auth/EmailAuthScreen';
import { LandingScreen as Landing } from '../screens/auth/LandingScreen';
import {
  PrivacyScreen as Privacy,
  StandalonePrivacyScreen as StandalonePrivacy,
  StandaloneTermsScreen as StandaloneTerms,
  TermsScreen as Terms,
} from '../screens/legal';
import { MeetingDetailsScreen as MeetingDetails } from '../screens/meetings/MeetingDetailsScreen';
import { MeetingFormScreen } from '../screens/meetings/MeetingFormScreen';
import { NotesScreen as NotesView } from '../screens/notes/NotesScreen';
import { TasksScreen as TasksView } from '../screens/tasks/TasksScreen';
import { PricingScreen as Pricing } from '../screens/pricing/PricingScreen';
import { SettingsScreen as Settings } from '../screens/settings/SettingsScreen';
import { WhatsAppConnectScreen as WhatsAppConnect } from '../screens/settings/WhatsAppConnectScreen';
import { SummaryConnectScreen as SummaryConnect } from '../screens/summaries/SummaryConnectScreen';
import { SummaryInboxScreen as SummaryInbox } from '../screens/summaries/SummaryInboxScreen';
import { SummaryViewScreen as SummaryView } from '../screens/summaries/SummaryViewScreen';
import { SummaryCommitmentsScreen as SummaryCommitments } from '../screens/summaries/SummaryCommitmentsScreen';
import { MattersScreen as Matters } from '../screens/matters/MattersScreen';
import { GoodMorningScreen as GoodMorning } from '../screens/home/GoodMorningScreen';

// ---- Main group --------------------------------------------------------------------------------

export const DashboardScreen = Dashboard;
export const ChooseCreationMethodScreen = ChooseCreationMethod;
export const CreateMeetingScreen = MeetingFormScreen;
export const TotalMeetingsScreen = MeetingsList;
export const CalendarScreen = CalendarView;
export const NotesScreen = NotesView;
export const TasksScreen = TasksView;
export const SettingsScreen = Settings;
/** "Profile" shows the settings screen (account section first). */
export const ProfileScreen = Settings;
export const AlertSettingsScreen = AlertSettings;
export const AIChatScreen = AssistantScreen;
export const AIInsightsScreen = AIInsights;
export const PrivacyScreen = Privacy;
export const TermsScreen = Terms;
export const CalendarSyncScreen = CalendarSync;
export const PricingScreen = Pricing;
export const WhatsAppConnectScreen = WhatsAppConnect;
// M10: meeting summaries by email (docs/v2/M10-DESIGN.md section 9).
export const SummaryConnectScreen = SummaryConnect;
export const SummaryInboxScreen = SummaryInbox;
export const SummaryViewScreen = SummaryView;
// M11: summaries become commitments (docs/v2/M11-DESIGN.md section 3).
export const SummaryCommitmentsScreen = SummaryCommitments;
export const MattersScreen = Matters;
export const GoodMorningScreen = GoodMorning;

// ---- Meetings: live meeting from `meetingId` -----------------------------------------------------

export const MeetingDetailsScreen = MeetingDetails;
export const EditMeetingScreen = MeetingFormScreen;

// ---- Auth group -----------------------------------------------------------------------------

export const LandingScreen = Landing;
export const EmailAuthScreen = EmailAuth;

/** Privacy / Terms in the Auth and Onboarding groups (no Main header above them). */
export const StandalonePrivacyScreen = StandalonePrivacy;
export const StandaloneTermsScreen = StandaloneTerms;
