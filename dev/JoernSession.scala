// This adapter targets the exact FlatGraph version in Joern 4.0.564.
// Cache detached frontend additions only. Every build gets a new CPG.
package flatgraph {
  import com.github.javaparser.{JavaParser, ParserConfiguration}
  import com.github.javaparser.ast.body.MethodDeclaration
  import io.joern.javasrc2cpg.{Config, JavaSrc2Cpg}
  import io.joern.javasrc2cpg.passes.{AstCreationPass, OuterClassRefPass, TypeInferencePass}
  import io.joern.x2cpg.X2Cpg
  import io.joern.x2cpg.passes.frontend.{JavaConfigFileCreationPass, MetaDataPass, TypeNodePass}
  import io.shiftleft.codepropertygraph.generated.Cpg
  import java.nio.file.{Files, Path}
  import scala.jdk.CollectionConverters.*
  import scala.util.Try

  object DtFrontend {
    private case class Fragment(updates: Array[DiffGraphBuilder.RawUpdate], types: Set[String]) {
      // FlatGraph assigns storedRef while applying additions. Clear those
      // references before the old graph is released. Never retain stored nodes.
      def detach(): Unit = {
        val visitor = new BatchedUpdateInterface {
          def countProperty(n: DNode, k: Int, count: Int): Unit = ()
          def visitContainedNode(n: DNodeOrNode): Unit = n match {
            case node: DNode if node.storedRef.isDefined =>
              node.storedRef = None
              node.countAndVisitProperties(this)
            case _: DNode => ()
            case _ => throw new IllegalStateException("Expected detached AST nodes")
          }
        }
        updates.foreach {
          case n: DNode => visitor.visitContainedNode(n)
          case e: DiffGraphBuilder.AddEdgeUnprocessed =>
            visitor.visitContainedNode(e.src)
            visitor.visitContainedNode(e.dst)
          case _ => throw new IllegalStateException("Unexpected AST mutation")
        }
      }
    }
    private var fragments = Map.empty[String,Fragment]
    private var hashes = Map.empty[String,String]
    private var previous: Path = null

    // Require syntactically valid Java with identical declarations, imports,
    // fields and initializers. An uncertain comparison forces a full pass.
    private def shape(file: Path): String = {
      val parser = new JavaParser(new ParserConfiguration().setLanguageLevel(ParserConfiguration.LanguageLevel.JAVA_21))
      val result = parser.parse(file)
      require(result.isSuccessful)
      val unit = result.getResult.get()
      unit.findAll(classOf[MethodDeclaration]).asScala.foreach(_.removeBody())
      unit.toString
    }
    private def bodyOnly(root: Path, file: String): Boolean =
      file.endsWith(".java") && Try(shape(previous.resolve(file)) == shape(root.resolve(file))).getOrElse(false)

    def build(root: Path, output: String, manifest: String): ujson.Value = {
      val current = ujson.read(Files.readString(Path.of(manifest))).obj.map((k,v) => k -> v.str).toMap
      val changes = current.keys.filter(k=> !hashes.get(k).contains(current(k))).toSet
      val compatible = fragments.nonEmpty && current.keySet == hashes.keySet &&
        changes.size <= 64 && changes.forall(bodyOnly(root,_))
      val reuse = if (compatible) fragments -- changes else Map.empty[String,Fragment]
      fragments = Map.empty
      val next = new java.util.concurrent.ConcurrentHashMap[String,Fragment]()
      val config = Config(cacheJdkTypeSolver=true).withInputPath(root.toString).withOutputPath(output).withDelombokMode("no-delombok")
      var total = 0
      var reused = 0
      X2Cpg.withNewEmptyCpg(output,config) { (graph,cfg) =>
        new MetaDataPass(graph,JavaSrc2Cpg.language,cfg.inputPath).createAndApply()
        val pass = new AstCreationPass(cfg,graph) {
          override def runOnPart(builder: DiffGraphBuilder, file: String, acc: AstCreationPass.Accumulator): Unit = {
            val part = reuse.getOrElse(file, {
              val fresh = Cpg.newDiffGraphBuilder
              val local = createAccumulator()
              super.runOnPart(fresh,file,local)
              Fragment(fresh.buffer.toArray,local.usedTypes.toSet)
            })
            builder.buffer ++= part.updates
            acc.usedTypes ++= part.types
            next.put(file,part)
          }
        }
        try pass.createAndApply()
        finally {
          pass.sourceParser.cleanupDelombokOutput()
          pass.clearJavaParserCaches()
          pass.closeTypeSolvers()
        }
        total = pass.sourceParser.relativeFilenames.size
        reused = next.keySet.asScala.count(reuse.contains)
        // Recreate global resolution even if just one method body changed.
        new OuterClassRefPass(graph).createAndApply()
        JavaConfigFileCreationPass(graph,config=cfg).createAndApply()
        TypeNodePass.withRegisteredTypes(pass.usedTypes(),graph).createAndApply()
        new TypeInferencePass(graph).createAndApply()
      }.get.close()
      // An unfamiliar frontend mutation must disable caching for this build.
      if (next.size == total && next.keySet.asScala.forall(current.contains) &&
          next.values.asScala.forall(_.updates.nonEmpty) &&
          Try(next.values.asScala.foreach(_.detach())).isSuccess) {
        fragments = next.asScala.toMap
        hashes = current
        previous = root
      }
      ujson.Obj("files"->total,"reused"->reused,"rebuilt"->(total-reused))
    }
  }
}

object DtSession {
  def main(args: Array[String]): Unit = {
    val channel = System.out
    System.setOut(System.err)
    val input = scala.io.Source.stdin.getLines()
    for (line <- input) {
      val command = ujson.read(line).arr.map(_.str).toArray
      val values = command.tail
      val result = command.head match {
        case "parse" => flatgraph.DtFrontend.build(java.nio.file.Path.of(values(0)),values(1),values(2))
        case "DtEnrich" => DtEnrich.main(values); ujson.Obj()
        case "DtQuery" => DtQuery.main(values); ujson.Obj()
        case "DtFlowMap" => DtFlowMap.main(values); ujson.Obj()
        case _ => throw new IllegalArgumentException("Unknown command")
      }
      channel.println(ujson.write(result))
      channel.flush()
    }
    System.exit(0)
  }
}
