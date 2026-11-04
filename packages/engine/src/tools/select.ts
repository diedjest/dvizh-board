/**
 * The Select tool. It has no behavior yet: picking, marquee, move and resize arrive with the
 * selection milestone (M07b). It exists now so the tool framework, the `V` shortcut and the
 * default tool have something real to run.
 */
import { Tool } from './tool';

export class SelectTool extends Tool {
  readonly id = 'select';
}
