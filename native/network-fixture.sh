#!/bin/sh
# For disposable Linux CI runners only. Refuse to reuse an existing namespace.
set -eu
test "${DT_TEST_NATIVE_NETWORK:-}" = 1 || exit 1
test ! -e /run/netns/dt-test
if grep -Eq 'dt-(app|mirror|unrelated)\.test' /etc/hosts; then exit 1; fi
sudo ip netns add dt-test
fixture=''
cleanup(){
  if [ -n "$fixture" ]; then sudo kill "$fixture" 2>/dev/null || true; fi
  sudo ip netns del dt-test || true
  sudo sed -i '/# dt-network-test$/d' /etc/hosts
}
trap cleanup EXIT
sudo ip link add dt-net type veth peer name app netns dt-test
sudo ip address add 192.0.2.65/29 dev dt-net
sudo ip link set dt-net up
for ip in 66 67 68; do sudo ip -n dt-test address add "192.0.2.$ip/29" dev app; done
sudo ip -n dt-test link set app up
sudo ip -n dt-test link set lo up
printf '192.0.2.66 dt-app.test # dt-network-test\n192.0.2.67 dt-mirror.test # dt-network-test\n192.0.2.68 dt-unrelated.test # dt-network-test\n' | sudo tee -a /etc/hosts >/dev/null
sudo ip netns exec dt-test sudo -u "$(id -un)" "$(command -v node)" -e '
  if (process.argv[1]) {
    const jar=require("node:fs").readFileSync(process.argv[1]);
    const jdbc=process.argv[2] && require("node:fs").readFileSync(process.argv[2]);
    require("node:http").createServer((req,res)=>{
      const artifact=req.url==="/lab/demo/1/demo-1.jar"?jar:req.url==="/lab/jdbc/1/jdbc-1.jar"?jdbc:null;
      if(req.socket.remoteAddress!=="192.0.2.65" || !artifact)return res.writeHead(404).end();
      if(req.headers.authorization!=="Basic "+Buffer.from("fixture-reader:fixture-only-secret").toString("base64"))
        return res.writeHead(401,{"WWW-Authenticate":"Basic realm=fixture"}).end();
      res.writeHead(200,{"content-length":artifact.length}).end(artifact);
    }).listen(15443,"0.0.0.0");
  }
  require("node:net").createServer(s=>{
    s.on("error",()=>{});
    s.once("data",()=>{
      if(s.remoteAddress!=="192.0.2.65") return s.destroy();
      const chunk=Buffer.alloc(1024*1024,65);
      let left=65;
      const next=()=>left-- > 0?s.write(chunk,next):s.end();
      next();
    });
  }).listen(15444,"192.0.2.68");
  for (const p of [15441,15442]) {
    require("node:net").createServer(s=>{
      s.on("error",()=>{});
      s.once("data",()=>{
        if(s.remoteAddress==="192.0.2.65") s.end(s.localAddress+":"+s.localPort);
        else s.destroy();
      });
    }).listen(p,"0.0.0.0");
  }' "${DT_JUNIT_JAR:-}" "${DT_POSTGRES_JAR:-}" &
fixture=$!
node native/ssh-smoke.cjs
