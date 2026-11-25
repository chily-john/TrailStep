// Front door for the custom-provider family: rendering the caller-declared
// provider argv. Outside importers (interactive and working dispatch) use this
// module; the renderer stays private to the family.
export { renderCustomProviderArgs } from "./render-custom-provider-args.js";
