This local module is the non-test Go files from `golang.org/x/crypto/ssh`
v0.61.0, under the upstream BSD license. Its module path allows it to use
the same upstream internal packages. It is used only by interactive PTYs.
SFTP and test servers use the unmodified upstream package.

The only source change is `channelWindowSize` in `channel.go`: 2 packets
instead of 64. The upstream API does not expose this value. Keep the packet
size and window replenishment logic unchanged.

For every x/crypto upgrade, including security patches, refresh the non-test
Go sources and LICENSE from the matching module, update both module versions,
and reapply that one change. Run the backend SSH flood and login tests.
