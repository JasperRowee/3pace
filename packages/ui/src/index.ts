export { cn } from "./cn";

export {
  BotAvatar,
  GrokAvatar,
  avatarStateForTurnPhase,
  botInk,
  botLook,
  stateForBot,
  type BotAvatarProps,
  type BotAvatarSource,
  type BotLook,
  type GrokAvatarProps,
} from "./avatar";

export {
  THREE_PACE_FACES,
  normalizeBotState,
  quatFromEuler,
  quatMultiply,
  quatNormalize,
  quatSlerp,
  renderThreePaceBotSvg,
  renderThreePaceSilhouetteSvg,
  resolveThreePaceColor,
  resolveThreePaceFace,
  resolveThreePaceShape,
  rotateVecByQuat,
  stepSpring,
  type BotPose,
  type Quat,
  type StaticBotSvgOptions,
  type ThreePaceBotController,
  type ThreePaceCoreState,
  type ThreePaceFace,
  type ThreePaceShape,
  type Vec3,
} from "./threePaceBotEngine";

export {
  GroupAvatar,
  PersonAvatar,
  type GroupAvatarProps,
  type PersonAvatarProps,
} from "./group-avatar";

export {
  Badge,
  Button,
  IconButton,
  type BadgeProps,
  type ButtonProps,
  type IconButtonProps,
} from "./primitives";

export {
  Checkbox,
  SegmentedControl,
  Switch,
  type CheckboxProps,
  type SegmentedControlProps,
  type SwitchProps,
} from "./toggles";

export {
  ContextMenu,
  SelectMenu,
  type ContextMenuItem,
  type ContextMenuProps,
  type SelectMenuProps,
} from "./menus";

export {
  Modal,
  SplitPane,
  type ModalProps,
  type SplitPaneProps,
} from "./overlays";

export {
  CommandPalette,
  type CommandPaletteItem,
  type CommandPaletteProps,
} from "./command-palette";

export {
  ThreePaceEmoji,
  THREEPACE_QUICK_REACTIONS,
  THREEPACE_REACTION_CATEGORIES,
  THREEPACE_EMOJI_LABELS,
  type ThreePaceEmojiProps,
  type ThreePaceEmojiCategory,
  type ThreePaceEmojiMeta,
} from "./ThreePaceEmoji";

export {
  FluentEmoji,
  QUICK_FLUENT_EMOJIS,
  FLUENT_EMOJI_PICKER_LIST,
  FLUENT_EMOJI_LABELS,
  hasFluentEmoji,
  type FluentEmojiProps,
} from "./fluentEmoji";

export {
  ActionCardView,
  ContextCapsuleChip,
  type ActionCardViewProps,
  type ActionResolution,
  type ContextCapsuleChipProps,
} from "./cards";
