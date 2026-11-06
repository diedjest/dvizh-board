/**
 * The item definitions that ship with the app. Later milestones add theirs (text, formula, plane,
 * scene3d, frame) here, or an extension registers its own on the same registry.
 */
import { createGroupDef } from './group-def';
import { imageDef } from './image-def';
import { ItemDefRegistry } from './item-def';
import { shapeDef } from './shape-def';
import { strokeDef } from './stroke-def';

export function createItemDefs(): ItemDefRegistry {
  const registry = new ItemDefRegistry().register(strokeDef).register(shapeDef).register(imageDef);
  return registry.register(createGroupDef(registry));
}
