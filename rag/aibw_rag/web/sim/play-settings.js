import { SettingsScene } from "./settings.js";
import { SettingsStory } from "./settings-story.js";

export async function create({ stage, refresh, options: { host } }) {
  const view = await host.settings();
  const scene = new SettingsScene(stage, view, { refresh, lab: host.lab });
  const story = new SettingsStory(view, scene, stage.renderer !== null, host.lab);
  return {
    length: scene.length,
    describe: (step) => story.describe(step),
    extra: (step) => story.extra(step),
    renew: () => story.renew(),
    enter: (step, snap) => scene.enter(step, snap),
    update: (dt) => scene.update(dt),
    tap: (ray) => scene.tap(ray),
    over: (ray) => scene.over(ray),
    get settled() {
      return scene.settled;
    },
    get busy() {
      return scene.held >= 0;
    },
    get chosen() {
      return scene.chosen;
    },
    restore: (chosen) => scene.restore(chosen),
    hide: () => scene.hide(),
    dispose: () => scene.dispose(),
  };
}
