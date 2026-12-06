# 死命令孪生（`gate:文档可执行` 的正向对照，**故意写错，不许"修好"**）

这份文件是闸门自己的鉴别力对照：它里面的命令**必须**被 `gate:文档可执行` 扫出来判红。
如果哪天闸门报"文档全部可执行"却漏掉了这里，说明闸门瞎了（正则没匹配 `$ node …` 那一行），
而不是文档变好了。

```
$ node tools/accept/__does_not_exist_probe__.mjs --milestone M0

$ node tools/accept/m0_cloud.mjs --case no-such-case-probe
```
