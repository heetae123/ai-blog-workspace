import { SettingsScene } from "/assets/sim/settings.js";
import { SettingsStory } from "/assets/sim/settings-story.js";

export async function create({ stage, api, refresh }) {
  const view = await api("GET", "/studio/simulate/settings");
  const scene = new SettingsScene(stage, view, { refresh });
  const story = new SettingsStory(view, scene, stage.renderer !== null);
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
