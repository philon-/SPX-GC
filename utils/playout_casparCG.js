
// ================== functions alphabetical order  ==================================================

const logger = require('./logger.js');
const { config } = require('./spx_config.js');
const fs = require('fs');
const path = require('path')
const moment = require('moment');


module.exports = {

    isDisabled: function (serverName) {
      let outcome = false;
      config.casparcg.servers.forEach((item,index) => {
        // console.log('Iterating server ' + item.name + ', disabled = ' + item.disabled);
        // Server names match case-insensitively, as in getSockIndex.
        if (String(item.name).toLowerCase() == String(serverName).toLowerCase() && item.disabled == true) {
          outcome = true
        }
      });
      return outcome;
    },


    clearChannelsFromGCServer: function (serverName='') {
      // Clears channels 1-8 of the given server, or of every connected
      // server that is not switched off in SPX when no name is given (a
      // disabled server is outside SPX's control). Returns false (and
      // clears nothing) when the named server is not configured.
      //TODO: add 2nd parameter an Array of layer numbers...
      let ClearAMCPCommand = 'CLEAR 1\r\n CLEAR 2\r\n CLEAR 3\r\n CLEAR 4\r\n CLEAR 5\r\n CLEAR 6\r\n CLEAR 7\r\n CLEAR 8\r\n';
      let sockets = global.CCGSockets.filter((socket) => !this.isDisabled(socket.spxname)); // servers added to config after startup have no socket yet
      if (serverName) {
        sockets = [this.getServerSocket(serverName)];
        if (!sockets[0]) {
          logger.warn('Cannot clear CasparCG server [' + serverName + ']: not configured.');
          return false;
        }
      }
      sockets.forEach((socket) => socket.write(ClearAMCPCommand));
      logger.verbose('Clearing CasparCG [server: ' + serverName + ']');
      return true;
  },


  CGComponentFactory: function (fieldID, value) {
    // Generate template data entry XML for CasparCG.
    // decodeURIComponent and UnSwapCharacters() added here to workaround issue #5.
    // require ..... fieldID, such as 'f0' and value such as 'Tuomo'
    // returns ..... component element as xml string (not yet escaped for
    // AMCP, see amcpString), example:
    /*
    <componentData id="f0">
        <data id="text" value="Donald Trump"/>
    </componentData>
    */

    logger.debug('CGComponentFactory (for XML data only) - fieldID: ' + fieldID + ', value: ' + value);

    let decodedValue = value || ""; // changed again. Was += " " and then "null" <:-/
    try {
      decodedValue = decodeURIComponent(decodedValue);
    } catch (error) {
      // Not URI-encoded (such as "100%"): use as is.
    }
    return `<componentData id="${xmlAttribute(fieldID)}"><data id="text" value="${xmlAttribute(decodedValue)}"/></componentData>`;
  },



  playoutController: function (data){
    // We get data object which has
    // - data.command (ADD | STOP | UPDATE)

    // let GFX_Teml = data.relpathCCG; // before  1.0.7
    // let GFX_Teml = 'http://' + ip.address() + ':' + config.general.port + '/templates/' + data.relpathCCG + '.html'; // changed to http in 1.0.7
    // let GFX_Teml = 'http://localhost:' + config.general.port + '/templates/' + data.relpathCCG + '.html'; // accidentally left to "localhost" in 1.0.8. Oops <:-O

    // 1.0.12 - Check if we do have CCG servers configured
    let CCGSERVER = global.CCGSockets[this.getSockIndex(data.playserver)];
    if (!CCGSERVER || typeof CCGSERVER === 'undefined') {
        logger.verbose('No CasparCG servers configured (or server [' + data.playserver + '] not found) in SPX-GC. Skipping CCG command ' + data.command);
        return
      }

    if (!data.playserver || data.playserver=='' || typeof data.playserver === 'undefined') {
        logger.verbose('No CasparCG server configured in the template. Skipping CCG command ' + data.command);
        return
      }

    if (this.isDisabled(data.playserver)===true) {
      logger.verbose('Server ' + data.playserver + ' temporarily disabled, canceling playout commands.' );
      return;
    }

    if (!/^\d+$/.test(String(data.playchannel)) || !/^\d+$/.test(String(data.playlayer))) {
      logger.warn('Invalid CasparCG channel [' + data.playchannel + '] or layer [' + data.playlayer + ']. Skipping CCG command ' + data.command);
      return;
    }
    


    let GFX_Teml = getCCGTemplateFilepath(data.relpathCCG); //  v.1.0.9 = Supports both FILE or HTTP template paths, see config>general.casparcg-template-folder
    let GFX_Serv = data.playserver;
    let GFX_Chan = data.playchannel;
    let GFX_Laye = data.playlayer;
    let DataType = data.dataformat || 'json'; // added in 1.2.0
    let InvFunct = data.invoke;
    data.command = data.command.toUpperCase();

    // Notify user
    if ( !global.CCGSockets[this.getSockIndex(data.playserver)] ) {
      logger.warn('Server [' + GFX_Serv + '] not found in your config! Make sure configuration and project settings match.' )
    }

    logger.verbose('CasparCG playoutController - command ' + data.command + ', Template: ' + GFX_Teml, ', CasparCG: ' + GFX_Serv + ', ' + GFX_Chan + ', ' + GFX_Laye);
    logger.debug('CasparCG playoutController ' + JSON.stringify(data,null,4));
    logger.debug('Generating DATA for CasparCG [command ' + data.command + '], source: ' +  JSON.stringify(data.fields,null,4));
    let TEMPLATEDATA = "";
    let JSONFIELDS = []; // [field, value] pairs
    var DataStr = "";
    if (data.command == "ADD" || data.command == "UPDATE") {
        if (data.fields) {
          data.fields.forEach((item,index) => {
            logger.debug('  DATA --> ' + item.field + ' : ' + item.value);

            // Fixes "undefined" issue in AMCP playout
            let value = ""; // default value if null or undefined
            if (item.value!=null && typeof item.value !== 'undefined') {
              value = item.value.toString();
            }

            if (DataType == 'xml'){
              // generate data in XML format
              TEMPLATEDATA += this.CGComponentFactory(item.field, value); 
            } else {

              logger.debug('Generating JSON data for CasparCG, field: ' + item.field + ', value: ' + value);

              JSONFIELDS.push([item.field, value]);
            }
          });
        }
        if (DataType == 'xml'){
          // finalize XML format
          DataStr = "<templateData>" + TEMPLATEDATA + "</templateData>";
        } else {
          DataStr = JSON.stringify(Object.fromEntries(JSONFIELDS));
        }
      }

    logger.debug('[' + DataType + '] ' + DataStr);


    try {
      switch (data.command) {
        case 'ADD':
          global.CCGSockets[this.getSockIndex(data.playserver)].write('CG ' + GFX_Chan + '-' + GFX_Laye + ' ADD 1 "' + GFX_Teml + '" 1 "' + amcpString(DataStr) + '"\r\n');
          break;

        case 'UPDATE':
          global.CCGSockets[this.getSockIndex(data.playserver)].write('CG ' + GFX_Chan + '-' + GFX_Laye + ' UPDATE 1 "' + amcpString(DataStr) + '"\r\n');
          break;

        case 'STOP':
          global.CCGSockets[this.getSockIndex(data.playserver)].write('CG ' + GFX_Chan + '-' + GFX_Laye + ' STOP 1\r\n');
          break;

        case 'NEXT':
          global.CCGSockets[this.getSockIndex(data.playserver)].write('CG ' + GFX_Chan + '-' + GFX_Laye + ' NEXT 0\r\n');
          break;

        case 'INVOKE':
            global.CCGSockets[this.getSockIndex(data.playserver)].write('CG ' + GFX_Chan + '-' + GFX_Laye + ' INVOKE 1 "' + amcpString(InvFunct) + '"\r\n');
            break;

        default:
          logger.warn('CCG/Control (util) - Unknown command: ' + data.command);
      }
    } catch (error) {
      logger.error('ERROR in playoutController: ' + error)
    }

  }, // end add,





  VideoPlayerController: function (data) {
    // We get data object which has
    // - data.command (play | stop | fadeout)
    // returns ..... null when the command was sent, otherwise
    //               { status, message } (nothing is sent)

     // handle video commands
    let GFX_Serv = data.playserver;
    let GFX_Chan = data.playchannel;
    let GFX_Laye = data.playlayer;
    let GFX_CCGf = data.relpathCCG;
    let GFX_OPTS = data.playoptions || '';

    logger.info("VideoPlayerController / CasparCG: " + GFX_Serv + ", " + GFX_Chan + ", " + GFX_Laye + ", Videofile " + GFX_CCGf);
    logger.debug('CasparCG VideoPlayerController ' + JSON.stringify(data,null,4));

    // Request fields go into one AMCP command line: channel and layer must
    // be numbers, the file is sent as a quoted string, and the play options
    // (AMCP parameters such as LOOP MIX 25) must not break the line.
    let CCGSERVER = this.getServerSocket(GFX_Serv);
    if (!CCGSERVER) {
      return { status: 404, message: 'CasparCG server [' + GFX_Serv + '] is not configured.' };
    }
    if (!/^\d+$/.test(String(GFX_Chan)) || !/^\d+$/.test(String(GFX_Laye))) {
      return { status: 400, message: 'playchannel and playlayer must be numbers.' };
    }
    if (/[\r\n]/.test(String(GFX_OPTS))) {
      return { status: 400, message: 'playoptions must not contain line breaks.' };
    }

    switch (data.command) {
      case 'play':
        logger.verbose('Playing VIDEO / ' + GFX_CCGf);
        CCGSERVER.write(('PLAY ' + GFX_Chan + '-' + GFX_Laye + ' "' + amcpString(GFX_CCGf || '') + '" ' + GFX_OPTS).trim() + '\r\n');
        break;

      case 'stop':
        logger.verbose('Stopping VIDEO / ' + GFX_CCGf);
        CCGSERVER.write('STOP ' + GFX_Chan + '-' + GFX_Laye + '\r\n');
        break;

      case 'fadeout':
        logger.verbose('Fadeout VIDEO / ' + GFX_CCGf);
        // PLAY 1-10 CLEAR MIX 50
        CCGSERVER.write('PLAY ' + GFX_Chan + '-' + GFX_Laye + ' EMPTY MIX 13\r\n');
        break;

      default:
        logger.warn('CCG/controlvideo - Unknown command: ' + data.command);
        return { status: 400, message: 'Unknown command [' + data.command + '].' };
    }
    return null;
  }, // end video player







  getServerSocket: function (serverName) {
    // The connection to the named CasparCG server (name matched
    // case-insensitively), or undefined when there is none.
    return global.CCGSockets.find((s) => String(s.spxname).toLowerCase() == String(serverName).toLowerCase());
  },


  getSockIndex: function (SERVERNAME) {
    // Get an index of a CasparCG socket connection reference, not the object directly.
    // require .... SERVERNAME (example "TG")
    // returns .... CCG Server object INDEX (such as 0) 
    logger.debug('getSockIndex / Searching for Socket reference for connection "' + SERVERNAME + '"...');
    let serverIndex = "";
    CCGSockets.forEach(function (item, index) {
      if (global.CCGSockets[index].spxname.toLowerCase() == SERVERNAME.toLowerCase()) {
        serverIndex = index;
        logger.debug('getSockIndex found [' + global.CCGSockets[index].spxname + '] so index is [' + serverIndex + '].');
      }
      else {
        logger.debug('getSockIndex skipping ' + global.CCGSockets[index].spxname) + '...';
      }
    });
    return serverIndex;
  }

} // end of exports PlayoutCCG.<functionName>


// Escapes a string for use inside a double-quoted AMCP parameter: CasparCG
// reads \\ as \, \" as " and \n as a line break. A command is one line, so
// line breaks (CRLF, CR or LF) are always sent as \n.
function amcpString(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r\n|\r|\n/g, '\\n');
}

// Escapes a string for an XML attribute value. Line breaks and tabs are
// character references: an XML parser turns them into spaces otherwise.
function xmlAttribute(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    .replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
}


function getCCGTemplateFilepath(fileRef) {
  // Added in 1.0.9.
  // Return either the "simple filepath" or "full URL" for the CasparCG command.
  const spx = require('./spx_server_functions.js');
  let TemplateSource = spx.getTemplateSourcePath()
  let TemplatePathForCasparCGServer

  if ( TemplateSource.substring(0, 4)=='http' )
    // HTTP
    TemplatePathForCasparCGServer  = TemplateSource + ':' + config.general.port + '/templates/' + fileRef + '.html'; // 
  else {
    // FILE
    TemplatePathForCasparCGServer =  fileRef; // as-is, a filepath in CasparCG server's own template-path directory
  }
  return TemplatePathForCasparCGServer
}
