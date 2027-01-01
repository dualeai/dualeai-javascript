// Written by scripts/build.mjs: the thread that holds the connections of the hosts, as one text. Empty where there is no
// thread, in a page and on Workers.
declare module "#thread" {
  const thread: string;
  export default thread;
}
