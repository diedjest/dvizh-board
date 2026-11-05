/**
 * The item definitions that ship with the app. Later milestones add theirs (text, formula, image,
 * plane, scene3d, frame, group) here, or an extension registers its own on the same registry.
 */
import { ItemDefRegistry } from './item-def';
import { shapeDef } from './shape-def';
import { strokeDef } from './stroke-def';

export function createItemDefs(): ItemDefRegistry {
  return new ItemDefRegistry().register(strokeDef).register(shapeDef);
}
