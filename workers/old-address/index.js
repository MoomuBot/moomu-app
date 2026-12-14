// See wrangler.toml: the old address hands everything to moomu-edge.
export default {
  fetch(request, env) {
    return env.MOOMU.fetch(request);
  },
};
