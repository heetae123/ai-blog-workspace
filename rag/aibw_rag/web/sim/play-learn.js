import { LearnScene } from "./learn.js";
import { LearnStory } from "./learn-story.js";

export async function create({ stage, refresh, options: { host } }) {
  const view = await host.learning();
  const scene = new LearnScene(stage, view, { refresh });
  const story = new LearnStory(view, scene, stage.renderer !== null, host.lab);
  return {
    length: scene.length,
    describe: (step) => story.describe(step),
    extra: (step) => story.extra(step),
    renew: () => story.renew(),
    enter: (step, snap) => scene.enter(step, snap),
    update: (dt, time) => scene.update(dt, time),
    tap: (ray) => scene.tap(ray),
    over: (ray) => scene.over(ray),
    get settled() {
      return scene.settled;
    },
    get chosen() {
      return scene.chosen;
    },
    restore: (chosen) => scene.restore(chosen),
    hide: () => scene.hide(),
    dispose: () => scene.dispose(),
  };
}
