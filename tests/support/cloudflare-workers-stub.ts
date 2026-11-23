// Node stand-in for the workerd-only `cloudflare:workers` module so unit tests
// can import Worker source. Real runtime behaviour is covered in Miniflare.
export class WorkerEntrypoint {}
export class DurableObject<Env> {
  readonly ctx: import("@cloudflare/workers-types").DurableObjectState;
  readonly env: Env;
  constructor(ctx: import("@cloudflare/workers-types").DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
  }
}
