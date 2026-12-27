import { LearnScene } from "/assets/sim/learn.js";
import { LearnStory } from "/assets/sim/learn-story.js";

export async function create({ stage, api, refresh }) {
  const view = await api("GET", "/studio/simulate/learning");
  const scene = new LearnScene(stage, view, { refresh });
  const story = new LearnStory(view, scene, stage.renderer !== null);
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
