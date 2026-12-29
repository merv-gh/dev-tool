# Linux helper for the private network namespace. The primary relay runs
# without capabilities. A separate short-lived setup process installs rules.
FROM alpine/socat@sha256:c20bdf9720e300a0bf4995b28f795e45ff76ad1ad154a659e8e5f4e8e91e9ef6
RUN apk add --no-cache nftables
